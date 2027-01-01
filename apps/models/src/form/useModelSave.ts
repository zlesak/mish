// The workflow of the form's save (#553): the question about the impact of new files, the create or the edit, its
// processing, the publish, and what becomes of each of these when it fails, has no answer or ends after the form was
// left. Here the steps are joined with the state of the form: the steps before a write are saveCheck.ts, the write
// modelWrite.ts (its requests saveSend.ts), what the page does with it savePage.ts, and what the form shows saveState.ts.
// Not through storeItem (@mish/remote-kit/store-item), which the other forms store with: a model's create and edit answer
// with an operation, not with the item. A create stays open until its operation ends, a failed earlier one is followed
// by a new create in the same press, an unknown publish that turns out stored is taken over where storeItem meets a
// conflict, and the picture may write twice. The requests underneath are the shared ones (@mish/api-client).
import { useCallback, useEffect, useReducer, useRef, useState, type Dispatch, type RefObject } from 'react';
import { useNavigate } from 'react-router';
import { answerWithin, type LostSave, type OpenCreate, useTakesLong } from '@mish/api-client';
import { previewModelImpact, type AreaMapping, type Model, type ModelInput } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { useSaveRun } from '@mish/remote-kit/save';
import { useLeaveGuard } from '@mish/ui/leave-guard';
import { useFailureFocus } from '@mish/ui/notification';
import { hrefs } from '../routes';
import { detailsOf, type DetailFields } from './details';
import { toApiTree, withReplacements, type buildTree, type FormFinding } from './files';
import { formChanges } from './formChanges';
import { writeModel, type Press } from './modelWrite';
import { pressSave, overtook, sayFileGone, settle, usePressGoesOn, type Resume, type Waiting } from './saveCheck';
import { useSavedFiles, useSavePage, type SavePage } from './savePage';
import { storedTreeOf, type Unsettled } from './saveRequests';
import { TERMINAL } from './saveSend';
import { saveStateReducer, startSaveState, type SaveAction, type SaveButton, type SaveState } from './saveState';
import { useModelPicture } from './useModelPicture';
import type { useUploads } from './useUploads';

export interface ModelSaveInput {
  /** The model as the form was opened with; absent while a new one is written. */
  opened: Model | undefined;
  /** The form started from the version just read by "Načíst aktuální verzi". */
  reloaded: boolean;
  basePath: string;
  events: RemoteAppProps['events'];
  /** A new model was saved and the form stays: the page then keeps it under the model's edit address. */
  onCreated: (id: string) => void;
  /** Reads the model again; resolves with why it could not be read. */
  reload: () => Promise<unknown>;
  fields: DetailFields & { mainChoice: string | null };
  uploads: ReturnType<typeof useUploads>;
  /** The files as the form would send them now (files.ts buildTree). */
  built: ReturnType<typeof buildTree>['tree'];
  /** Files of the form that are not (yet) part of the tree. */
  unplaced: readonly unknown[];
  checks: { errors: readonly FormFinding[]; warnings: readonly FormFinding[]; pending: number };
  /** The save bar: its buttons get the focus back. */
  barRef: RefObject<HTMLDivElement | null>;
  focusFile: (key: string) => void;
  /** A save was pressed while the check has errors: nothing is sent, the form says what is wrong. */
  onRefused: () => void;
}

/** What the form holds between its saves: ends that are not known yet, and a press that waits. */
function useSaveMemory() {
  const createRef = useRef<OpenCreate<ModelInput>>(undefined);
  const lostRef = useRef<LostSave<Model>>(undefined);
  const unsettledRef = useRef<readonly Unsettled[]>([]);
  const resumeRef = useRef<Resume>(undefined);
  return { createRef, lostRef, unsettledRef, resumeRef };
}

/** The button a save was started with gets the focus back (WCAG 2.4.3). */
function usePressedButton(returnTo: SaveState['returnTo'], barRef: RefObject<HTMLDivElement | null>) {
  const pressedButtonRef = useRef<SaveButton>('main');
  // A model published meanwhile has no "Publikovat": the button left takes its place.
  const find = useCallback(
    (button: SaveButton) =>
      barRef.current?.querySelector<HTMLElement>(`[data-save-button="${button}"]`) ??
      barRef.current?.querySelector<HTMLElement>('[data-save-button="draft"]'),
    [barRef],
  );
  const pressedButton = () => find(pressedButtonRef.current);
  useEffect(() => {
    const button = returnTo?.button;
    if (button) find(button)?.focus();
  }, [returnTo, find]);
  return { pressedButtonRef, pressedButton };
}

/** What a form holds, watched: for a save that ends late, and for the question about leaving. */
function useSaveWatch(
  fields: readonly unknown[],
  state: SaveState,
  { dirty, uploading }: { dirty: boolean; uploading: boolean },
  pressedButton: () => HTMLElement | null | undefined,
) {
  const { saving, checking, impact, conflict, publishError } = state;
  /** What the form holds now, for a save that ends after the teacher went on typing. */
  const fieldsRef = useRef(fields);
  useEffect(() => {
    fieldsRef.current = fields;
  });
  const navigate = useNavigate();
  // #715: the check before a save belongs to it: left during it, the save never goes out.
  const sending = saving !== null || checking !== false;
  const guard = useLeaveGuard(dirty || uploading, navigate, sending, conflict !== null || impact !== null);
  useFailureFocus(state.error ?? publishError, pressedButton, guard.pending !== null);
  const takesLong = useTakesLong(
    // Not while the processing runs: its progress is shown. A publish after it may hang like any other write.
    sending && (!saving?.operation || TERMINAL.has(saving.operation.state)),
  );
  return { fieldsRef, guard, sending, takesLong };
}

interface Answering extends Omit<Waiting, 'tryPublish'> {
  dispatch: Dispatch<SaveAction>;
  button: RefObject<SaveButton>;
  reload: ModelSaveInput['reload'];
}

/** What the dialogs of the form's save answer with, and a waiting press that goes on. */
function useSaveAnswers({ dispatch, button, reload, ...waiting }: Answering) {
  const { checks, requestSave } = waiting;
  const tryPublish = () =>
    checks.errors.length === 0 && checks.warnings.length > 0
      ? dispatch({ type: 'publishAsked', open: true })
      : void requestSave(true);
  usePressGoesOn({ ...waiting, tryPublish });
  return {
    tryPublish,
    // A version read starts another form; until then this one keeps its text and asks before leaving.
    async loadCurrent() {
      dispatch({ type: 'reloadStarted' });
      const error = await reload();
      dispatch({ type: 'reloadEnded', error });
    },
    /** "Zůstat", the close button or Escape: back to the button whose save met the conflict (#590, #638). */
    dismissConflict: () => dispatch({ type: 'conflictDismissed', button: button.current }),
    closePublishQuestion: () => dispatch({ type: 'publishAsked', open: false }),
    /** "Uložit koncept" of the dialog of warnings. */
    saveDraftFromQuestion() {
      void requestSave(false);
      // #764: the dialog would give the focus back to "Publikovat", which the save disables.
      dispatch({ type: 'focusAsked', button: 'draft' });
    },
    // To the button whose press asked: pressed in the dialog of warnings, it did not have the focus.
    dismissImpact: () => dispatch({ type: 'impactDismissed', button: button.current }),
  };
}

export function useModelSave(input: ModelSaveInput) {
  const { opened, reloaded, basePath, events, onCreated, reload, fields: typedFields, uploads } = input;
  const { built, unplaced, barRef, focusFile } = input;
  const { name, description, orientation, origin, mainChoice } = typedFields;
  const { errors, warnings, pending } = input.checks;
  const { entries, picked } = uploads;
  const { t } = useTranslation('models');

  // #525: the model as the server holds it, as far as this form knows: as opened, then with the edit the server accepted
  // from this form. The version and "changed" are judged against it; the fields stay the teacher's.
  const [model, setModel] = useState(opened);
  const editing = model !== undefined;
  const [state, dispatch] = useReducer(saveStateReducer, reloaded, startSaveState);
  const { saving, checking, filesUnknown, unanswered } = state;
  const publishUnknown = unanswered?.known === false;
  const { createRef, lostRef, unsettledRef, resumeRef } = useSaveMemory();
  const [openedProcessing] = useState(model?.processingState === 'processing');
  const { pressedButtonRef, pressedButton } = usePressedButton(state.returnTo, barRef);

  const picture = useModelPicture({ model, built, entries, pending });

  const typedAndPicked = { fields: typedFields, uploads, built, unplaced, pictureDirty: picture.dirty };
  const changes = formChanges(model, filesUnknown, typedAndPicked);
  const { filesChanged, dirtyFields, dirtyForm, allSaved } = changes;
  const dirty = saving === null && dirtyForm;
  const fields = [name, description, orientation, entries, mainChoice, picked, picture.choice, origin];
  const uploading = entries.some((e) => e.status === 'uploading');
  const watched = useSaveWatch(fields, state, { dirty, uploading }, pressedButton);
  const { fieldsRef, guard, sending, takesLong } = watched;
  const blocked = errors.length > 0 || sending;
  const running = useSaveRun();

  const takeOver = useSavedFiles(uploads);
  /** The files to send over the model `held` on the server, naming the pictures the new ones replace. */
  const filesOver = (held: Model['model']) => toApiTree(withReplacements(built!, entries, held));
  const storedFiles = (held: Model) =>
    storedTreeOf(held, { openedProcessing, filesUnknown, unsettled: () => unsettledRef.current });
  const shared = useSavePage({
    model,
    setModel,
    dispatch,
    guard,
    basePath,
    events,
    onCreated,
    changedSince: () => fieldsRef.current.some((value, i) => value !== fields[i]),
    name,
  });
  const checkPage = { isOpen: shared.isOpen, dispatch, button: pressedButtonRef };
  const fileGone = (error: unknown, held: Model, tree: Parameters<SavePage['fileGone']>[2]) =>
    sayFileGone({ error, held, tree }, { entries, lostRef, unanswered }, checkPage);
  const page: SavePage = {
    ...shared,
    filesOver,
    storedFiles,
    takeOver,
    sendFilesAgain: () => uploads.sendAgain(),
    fileGone,
  };

  const overtaken = (publish: boolean) => {
    const [, , , entriesNow, , pickedNow] = fieldsRef.current;
    const waits = { isOpen: () => guard.isOpen(), resumeRef, warnings };
    return overtook(publish, { ...waits, pressed: [entries, picked], now: [entriesNow, pickedNow] });
  };

  async function requestSave(publish: boolean) {
    if (running.isRunning()) return;
    if (errors.length > 0) return input.onRefused();
    pressedButtonRef.current = publish ? 'main' : 'draft';
    dispatch({ type: 'pressed' });
    const form = { model, built, filesChanged, filesUnknown, publishUnknown };
    await pressSave(publish, form, {
      ...checkPage,
      unsettled: () => unsettledRef.current.length > 0,
      settle: (publish) => settle(publish, { model: model!, unsettledRef, resumeRef, setModel, takeOver }, checkPage),
      filesOver,
      storedFiles,
      overtaken,
      save,
      fileGone,
      // An earlier save without an answer stays unaccounted for.
      sayLeftNotSaved: () =>
        shared.toasts.toastLeft(lostRef.current ? t('form.left.saveUnknown') : t('form.left.notSaved')),
    });
  }

  /** MOD-031 (PV-7): the dialog's preview again with the teacher's manual assignment of removed areas. */
  const recheckImpact = async (areaMapping: AreaMapping[]) =>
    answerWithin(
      previewModelImpact(model!.id!, {
        files: filesOver(await storedFiles(model!)),
        ...(areaMapping.length > 0 ? { areaMapping } : {}),
      }),
    );

  const save = (publish: boolean, areaMapping: AreaMapping[] = []) =>
    running.run(() => {
      const press: Press = {
        model,
        details: detailsOf(typedFields, model),
        built,
        entries,
        filesChanged,
        dirtyFields,
        dirtyForm,
        filesUnknown,
        unanswered,
        picture,
      };
      return writeModel(press, { publish, areaMapping }, { createRef, lostRef, unsettledRef }, page);
    });

  const answers = useSaveAnswers({
    dispatch,
    button: pressedButtonRef,
    reload,
    resumeRef,
    pending,
    checking,
    blocked,
    checks: { errors, warnings },
    focusFile,
    onRefused: input.onRefused,
    requestSave,
  });

  return {
    state,
    picture,
    model,
    editing,
    dirty,
    allSaved,
    publishUnknown,
    sending,
    takesLong,
    guard,
    requestSave,
    save,
    recheckImpact,
    ...answers,
    cancel: () => guard.go(editing ? hrefs.detail(basePath, model.id!) : hrefs.list(basePath)),
  };
}
