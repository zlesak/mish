// The workflow of the form's save (#553): the question about the impact of new files, the create or the edit, its
// processing, the publish, and what becomes of each of these when it fails, has no answer or ends after the form was
// left. What the form shows of it is in saveState.ts.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useReducer, useRef, useState, type RefObject } from 'react';
import { useNavigate } from 'react-router';
import {
  answerWithin,
  ApiError,
  createdItem,
  followOperation,
  isApiError,
  isStored,
  isUnanswered,
  sameContent,
  sendCreate,
  sendSave,
  type LostSave,
  type OpenCreate,
  useTakesLong,
} from '@mish/api-client';
import {
  createModel,
  getGetModelQueryKey,
  getListModelsQueryKey,
  previewModelImpact,
  updateModel,
  type AreaMapping,
  type Model,
  type ModelInput,
  type ModelPictureInput,
} from '@mish/api-client/models';
import { getOperation, type Operation } from '@mish/api-client/operations';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { useSaveRun } from '@mish/remote-kit/save';
import { useLeaveGuard } from '@mish/ui/leave-guard';
import { useFailureFocus } from '@mish/ui/notification';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { showToast } from '@mish/ui/toast';
import { hrefs } from '../routes';
import { detailsChanged, detailsOf, holdsDetails, holdsPicture, type DetailFields } from './details';
import {
  type buildTree,
  sameAsStored,
  sameStoredFiles,
  toApiTree,
  toStoredTree,
  withReplacements,
  type ApiFileNode,
  type FileEntry,
  type FormFinding,
} from './files';
import { needsDialog, promotesOtherTexture } from './impact';
import {
  isFileGone,
  publishedAt,
  publishVersion,
  readModel,
  storedTreeOf,
  uploadAt,
  type Unsettled,
} from './saveRequests';
import { saveStateReducer, startSaveState, type SaveButton } from './saveState';
import {
  isPictureNotSaved,
  pictureAfterFiles,
  pictureNotSaved,
  refusedPicture,
  taken,
  writeWithPicture,
} from './pictureSave';
import { mainFileOf, useModelPicture, type PictureShot } from './useModelPicture';
import type { useUploads } from './useUploads';
import { useSaveToasts } from './useSaveToasts';

const createUnknown = { type: 'about:blank', title: 'CREATE_UNKNOWN', status: 500, code: 'CREATE_UNKNOWN' };
const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

const warningId = ({ code, fileKey }: FormFinding) => `${code} ${fileKey ?? ''}`;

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

export function useModelSave(input: ModelSaveInput) {
  const { opened, reloaded, basePath, events, onCreated, reload, fields: typedFields, uploads } = input;
  const { built, unplaced, barRef, focusFile } = input;
  const { name, description, orientation, mainChoice } = typedFields;
  const { errors, warnings, pending } = input.checks;
  const { entries, picked } = uploads;
  const { t } = useTranslation('models');

  // #525: the model as the server holds it, as far as this form knows: as opened, then with the edit the server accepted
  // from this form. The version and "changed" are judged against it; the fields stay the teacher's.
  const [model, setModel] = useState(opened);
  const editing = model !== undefined;
  const [state, dispatch] = useReducer(saveStateReducer, reloaded, startSaveState);
  const { saving, checking, filesUnknown, unanswered, impact, conflict, publishError } = state;
  const saveError = state.error;
  const publishUnknown = unanswered?.known === false;
  /** A create without an answer: the next save repeats it instead of creating a second model (#646). */
  const createRef = useRef<OpenCreate<ModelInput>>(undefined);
  /** A save without an answer: the next one first reads whether it was stored. */
  const lostRef = useRef<LostSave<Model>>(undefined);
  /**
   * New files sent with saves whose end is not known, the latest last: what was sent, to take over once the server
   * holds one of them. A save without an answer does not forget an earlier one that is still being processed.
   */
  const unsettledRef = useRef<readonly Unsettled[]>([]);
  /**
   * A press that goes on once the form has taken over what the server holds. `seen`: the warnings the author knew of
   * when they pressed "Publikovat".
   */
  const resumeRef = useRef<{ publish: boolean; seen?: readonly string[] }>(undefined);
  const [openedProcessing] = useState(model?.processingState === 'processing');
  // The focus (WCAG 2.4.3): the button a save was started with.
  const pressedButtonRef = useRef<SaveButton>('main');
  const pressedButton = () =>
    barRef.current?.querySelector<HTMLElement>(`[data-save-button="${pressedButtonRef.current}"]`);
  useEffect(() => {
    const button = state.returnTo?.button;
    if (button) barRef.current?.querySelector<HTMLElement>(`[data-save-button="${button}"]`)?.focus();
  }, [state.returnTo, barRef]);

  const picture = useModelPicture({ model, built, entries, pending });

  /** The files differ from the stored tree (#244): only then the save replaces files (MOD-008, MOD-019 preview). */
  const filesChanged = editing ? filesUnknown || !sameAsStored(built, model.model) : entries.length > 0;
  const dirtyFields = filesChanged || picked.length > 0 || detailsChanged(typedFields, model);
  const dirtyForm = dirtyFields || picture.dirty;
  const dirty = saving === null && dirtyForm;
  // #525: also a file that is not (yet) part of the tree, so that "everything is saved" is not said about it.
  const allSaved = !dirtyForm && unplaced.length === 0 && entries.every((e) => e.status === 'clean');
  /** What the form holds now, for a save that ends after the teacher went on typing. */
  const fields = [name, description, orientation, entries, mainChoice, picked, picture.choice];
  const fieldsRef = useRef(fields);
  useEffect(() => {
    fieldsRef.current = fields;
  });
  const navigate = useNavigate();
  // #715: the check before a save belongs to it: left during it, the save never goes out.
  const sending = saving !== null || checking !== false;
  const guard = useLeaveGuard(
    dirty || entries.some((e) => e.status === 'uploading'),
    navigate,
    sending,
    conflict !== null || impact !== null,
  );
  useFailureFocus(saveError ?? publishError, pressedButton, guard.pending !== null);
  const takesLong = useTakesLong(
    // Not while the processing runs: its progress is shown. A publish after it may hang like any other write.
    sending && (!saving?.operation || TERMINAL.has(saving.operation.state)),
  );
  const blocked = errors.length > 0 || sending;
  const { toastLeft, warnNotSaved, warnPublishLeft, successToast } = useSaveToasts(name, () => guard.isOpen());
  const setSaveError = (error: unknown) => dispatch({ type: 'saveFailed', error });
  /** Nothing was saved: said on the form, or once it was left (#584) in a message. */
  const sayNotSaved = (error: unknown) => (guard.isOpen() ? setSaveError(error) : toastLeft(t('form.left.notSaved')));
  const running = useSaveRun();

  /** The files to send over the model `held` on the server, naming the pictures the new ones replace. */
  const filesOver = (held: Model['model']) => toApiTree(withReplacements(built!, entries, held));
  const storedTree = (held: Model) =>
    storedTreeOf(held, { openedProcessing, filesUnknown, unsettled: () => unsettledRef.current });

  /**
   * MOD-019 (R63): before a file replacement of an existing model is saved, ask the server what it would break. The
   * preview reads the checked uploads directly, so it answers before anything is processed. An impact (broken
   * questions or links, removed areas, or areas relinked by more than a new texture file – MOD-032, S5) opens the
   * dialog; none saves straight away. A failed preview saves nothing (the teacher retries).
   */
  /**
   * A save or its preview refused because a file it names is not the model's any more (#695). A newer version on the
   * server than `held` is somebody else's change: the conflict, as when a stored file of the form is gone, which only
   * the current version helps with. Else the files are named. False for another refusal.
   */
  async function fileGone(error: unknown, held: Model, tree: ApiFileNode | null) {
    const gone = isApiError(error) ? (error.errors ?? []).filter(isFileGone) : [];
    if (gone.length === 0) return false;
    dispatch({ type: 'readStarted', button: pressedButtonRef.current });
    let found: Model | undefined;
    let failure: unknown;
    try {
      found = await readModel(held.id!);
    } catch (readError) {
      failure = readError;
    }
    dispatch({ type: 'checkEnded' });
    if (!guard.isOpen()) return false;
    // Without the model it cannot be told what to advise.
    if (!found) {
      setSaveError(failure);
      return true;
    }
    // A save of this form without an answer may have raised the version.
    const own =
      (lostRef.current && isStored(found, lostRef.current)) || (unanswered && publishedAt(found, unanswered.version));
    const ids = tree ? gone.map((e) => uploadAt(tree, e.pointer ?? '')) : [];
    const named = entries.filter((e) => e.uploadId && ids.includes(e.uploadId));
    if (!own && ((found.version ?? 1) > (held.version ?? 1) || named.some((e) => e.stored)))
      dispatch({ type: 'conflictMet', saved: false });
    else setSaveError({ code: 'FILE_GONE', files: named.map((e) => e.file.name).join(', ') });
    return true;
  }

  /**
   * A file came or went while this press waited for the server: true, and the press goes on once the form holds what
   * it holds then. A form that was left takes no more files.
   */
  function overtaken(publish: boolean) {
    const [, , , entriesNow, , pickedNow] = fieldsRef.current;
    if (!guard.isOpen() || (entriesNow === entries && pickedNow === picked)) return false;
    resumeRef.current = { publish, seen: warnings.map(warningId) };
    return true;
  }

  async function requestSave(publish: boolean) {
    if (running.isRunning()) return;
    if (errors.length > 0) return input.onRefused();
    pressedButtonRef.current = publish ? 'main' : 'draft';
    dispatch({ type: 'pressed' });
    if (editing && unsettledRef.current.length > 0 && (await settle(publish))) return;
    if (overtaken(publish)) return;
    if (!editing || !built || !filesChanged) return save(publish);
    dispatch({ type: 'previewStarted', button: pressedButtonRef.current });
    let tree: ApiFileNode | null = null;
    try {
      tree = filesOver(await storedTree(model));
      const found = await answerWithin(previewModelImpact(model.id!, { files: tree }));
      // A file picked while the question was out: it is not in the answer, so the press goes on after it.
      if (overtaken(publish)) return;
      // #584: the question cannot be asked once the form was left, so nothing is sent.
      if (!needsDialog(found)) await save(publish);
      else if (guard.isOpen())
        dispatch({
          type: 'impactAsked',
          impact: { publish, impact: found, promotes: promotesOtherTexture(built, model.model) },
        });
      else toastLeft(t('form.left.notSaved'));
    } catch (error) {
      // #563: a new file sent again while its earlier processing still runs is refused as an unknown upload.
      if (
        filesUnknown &&
        isApiError(error) &&
        error.errors?.some((e) => e.code === 'UPLOAD_UNKNOWN') &&
        // eslint-disable-next-line mish/no-dropped-rejection -- unreadable: the save error below is shown
        (await readModel(model.id!).catch(() => undefined))?.processingState === 'processing'
      )
        setSaveError({ code: 'MODEL_PROCESSING' });
      else if (await fileGone(error, model, tree)) return;
      else if (isApiError(error) && error.code === 'VERSION_CONFLICT' && guard.isOpen())
        dispatch({ type: 'conflictMet', saved: false });
      // Nothing was sent, so after leaving (#584) it is certain that nothing was saved.
      else if (!guard.isOpen()) toastLeft(t('form.left.notSaved'));
      // Nothing was sent: an unanswered preview does not replace "the result of publishing is not known".
      else if (publishUnknown && isUnanswered(error)) dispatch({ type: 'publishFailed', failure: { error } });
      else setSaveError(error);
    } finally {
      dispatch({ type: 'checkEnded' });
    }
  }

  /**
   * Reads whether the server holds the files of a save whose end was not known and takes them over. True when this
   * press is done with: it goes on by itself after the next render, or waits because a file left the form.
   */
  async function settle(publish: boolean) {
    dispatch({ type: 'readStarted', button: pressedButtonRef.current });
    // eslint-disable-next-line mish/no-dropped-rejection -- unreadable: the caller keeps the save unsettled
    const found = await readModel(model!.id!).catch(() => undefined);
    dispatch({ type: 'checkEnded' });
    if (!found || found.processingState === 'processing' || !guard.isOpen()) return false;
    // Records with the same tree hold the same files: either will do.
    const held = unsettledRef.current.find(({ tree }) => sameStoredFiles(found.model, toStoredTree(tree)));
    if (!held) return false;
    const { sent, tree } = held;
    unsettledRef.current = [];
    // It is known now.
    dispatch({ type: 'filesSettled' });
    const { model: files, mainTexture, otherTextures } = found;
    setModel((held) => held && { ...held, model: files, mainTexture, otherTextures });
    if (!takeOver(sent, tree)) resumeRef.current = { publish };
    return true;
  }

  /** The entries become what a finished save stored; says so when a file the author sees leaves with it. */
  function takeOver(sent: readonly FileEntry[], tree: ApiFileNode) {
    const { released, removed } = uploads.saved(sent, tree);
    const names = (files: readonly FileEntry[]) => files.map((e) => e.file.name).join(', ');
    const said = [
      ...(released.length > 0 ? [t('form.removedSaved.released', { files: names(released) })] : []),
      ...(removed.length > 0 ? [t('form.removedSaved.removed', { files: names(removed) })] : []),
    ];
    if (said.length > 0)
      showToast({ tone: 'warning', title: t('form.removedSaved.title'), description: said.join(' ') });
    return said.length > 0;
  }

  /** MOD-031 (PV-7): the dialog's preview again with the teacher's manual assignment of removed areas. */
  const recheckImpact = async (areaMapping: AreaMapping[]) =>
    answerWithin(
      previewModelImpact(model!.id!, {
        files: filesOver(await storedTree(model!)),
        ...(areaMapping.length > 0 ? { areaMapping } : {}),
      }),
    );

  const create = (body: ModelInput) =>
    sendCreate(
      (input, key) => createModel(input, { headers: { 'Idempotency-Key': key } }),
      body,
      createRef,
      // #737: a create's answer is its operation.
      getOperation,
    );

  const queryClient = useQueryClient();
  /** #559: a page not on screen must not show its old copy while it reads again. */
  const dropCopies = (id?: string) => {
    if (id) queryClient.removeQueries({ queryKey: getGetModelQueryKey(id), exact: true, type: 'inactive' });
    queryClient.removeQueries({ queryKey: getListModelsQueryKey(), type: 'inactive' });
  };

  const save = (publish: boolean, areaMapping: AreaMapping[] = []) => running.run(() => write(publish, areaMapping));

  async function write(publish: boolean, areaMapping: AreaMapping[]) {
    // Whatever the save ends with (stored, a conflict, no answer), the other pages' copies are old.
    dropCopies(model?.id);
    dispatch({ type: 'saveStarted', publish });
    // An edit sends the tree only when the files changed (#244): kept stored files are named by their ids (MOD-022).
    let tree = built && (!editing || filesChanged) ? toApiTree(built) : null;
    const details = detailsOf(typedFields);
    let created: string | null = null;
    /** The server took the edit (and raised the version), however its processing ends. */
    let accepted = false;
    /** How the processing ended, as far as it is known. */
    let processing: string | undefined;
    /** The model is on the server as edited: what fails from here on is only its publishing. */
    let saved = false;
    /** The entries take over what the server holds; called only when the form stays on. */
    let keepStored: (() => void) | undefined;
    /** #563: after a publish without an answer the model turned out to be changed by someone else. */
    let changedByOthers = false;
    let stored = model;
    /** The write itself left the browser; false while only a read before it runs. */
    let sent = false;
    /** The picture this save takes with it, if one was to be made. */
    let shot: PictureShot = {};
    const warnPicture = () => {
      if (shot.failed)
        showToast({
          tone: 'warning',
          title: t('form.picture.notSaved.title'),
          description: shot.quota ? t('form.picture.quota') : t('form.picture.notSaved.text'),
        });
    };
    /** The end of a create's or an edit's processing, as far as the stream tells it. */
    const ended = async (operation: Operation) => {
      dispatch({ type: 'progressed', publish, operation });
      if (TERMINAL.has(operation.state)) return operation;
      const end = await followOperation(operation.id, {
        onOperation: (next) => dispatch({ type: 'progressed', publish, operation: next }),
      });
      const last = end.operation ?? operation;
      dispatch({ type: 'progressed', publish, operation: last });
      return last;
    };
    /**
     * #646: an earlier create had no answer and the form holds other content by now. It is sent again as it was; the
     * model it made is then edited like a stored one.
     */
    const settleCreate = async (first: OpenCreate<ModelInput>) => {
      const operation = await ended((await create(first.body)).created);
      // A failed processing removed the model: there is none to edit.
      if (operation.state === 'failed') return void (createRef.current = undefined);
      if (operation.state !== 'succeeded') throw new ApiError(createUnknown);
      const found = await createdItem(createRef, () => readModel(operation.resource!.id!));
      // Over the version the create made: a later change by someone else is a conflict.
      stored = { ...found, version: 1 };
      tree = built && !sameAsStored(built, found.model) ? filesOver(found.model) : null;
      if (!guard.isOpen()) return;
      setModel(stored);
      onCreated(stored.id!);
      guard.replace(hrefs.edit(basePath, stored.id!), SAME_PAGE_STATE);
      events.emit('content:changed', { kind: 'model', id: stored.id! });
    };
    const sendPublish = (modelId: string, own: number) => {
      const wasPublished = stored?.state === 'published';
      return publishVersion(modelId, own, wasPublished, (found) => {
        // Still at the author's version: not published (yet). Any other version is not of this publish.
        changedByOthers = found !== undefined && found.version !== own;
        // Never for a published model: the read before the next save takes one version more as this publish.
        if (!wasPublished) dispatch({ type: 'publishUnanswered', version: own, known: found !== undefined });
      });
    };
    const typed = () => guard.isOpen() && fieldsRef.current.some((value, i) => value !== fields[i]);
    /** The model as this save left it on the server. */
    const asSent = (modelId: string, published: boolean): Model => {
      const sent =
        stored ??
        ({
          id: modelId,
          ...details,
          version: 1,
          state: 'draft',
          model: toStoredTree(tree!),
        } as Model);
      const held = stored || !shot.input ? sent : { ...sent, ...taken(shot.input) };
      return published && held.state !== 'published'
        ? { ...held, state: 'published', version: (held.version ?? 1) + 1 }
        : held;
    };
    /** The form stays: what was typed meanwhile is unsaved. A new model takes the address of its edit page. */
    const stay = (held: Model, keepFocus = true) => {
      keepStored?.();
      dropCopies(held.id);
      setModel(held);
      dispatch({ type: 'saveStopped' });
      if (!editing) {
        onCreated(held.id!);
        // Without typing and with nothing to read on this page, the shell takes the focus to it as usual.
        guard.replace(hrefs.edit(basePath, held.id!), keepFocus ? SAME_PAGE_STATE : null);
      }
      events.emit('content:changed', { kind: 'model', id: held.id! });
    };
    const done = (modelId: string, published: boolean, found?: Model) => {
      warnPicture();
      if (!typed()) return finish(modelId, published);
      stay(found ?? asSent(modelId, published));
      showToast({ tone: 'warning', title: published ? t('form.publishedEarlier') : t('form.savedEarlier') });
    };
    /** Whether a stored model holds what this save sends. A failed processing leaves the files as they were. */
    const holds = (found: Model) =>
      holdsDetails(found, details) &&
      (tree !== null || holdsPicture(found, shot.input)) &&
      (sameAsStored(built, found.model) || (tree !== null && sameStoredFiles(found.model, stored?.model)));
    /** The model after a save without an answer; nothing can be told while its new files are processed. */
    const readStored = async (modelId: string, over: number, files: boolean) => {
      const found = await readModel(modelId);
      if (files && found.version !== over && found.processingState === 'processing')
        throw new ApiError({ type: 'about:blank', title: 'Processing', status: 409, code: 'MODEL_PROCESSING' });
      return found;
    };
    if (picture.needed) {
      shot = await picture.forSave();
      // The picture was all there was to save: the form stays with it, and says why.
      if (editing && !dirtyFields && !shot.input && picture.dirty && (!publish || stored!.state === 'published')) {
        dispatch({ type: 'saveStopped' });
        sayNotSaved(pictureNotSaved(shot));
        return;
      }
    }
    try {
      // #563: an earlier publish or save without an answer may have been stored (also later than the read after it).
      const lost = lostRef.current;
      if (stored && (unanswered || lost)) {
        let found: Model;
        try {
          found = await readStored(stored.id!, lost?.version ?? 0, lost !== undefined && filesUnknown);
        } catch (error) {
          // Nothing was sent, so this is not "could not be saved": the result of the publish is still not known.
          dispatch({ type: 'saveStopped' });
          if (!unanswered) {
            sayNotSaved(error);
            return;
          }
          dispatch({ type: 'publishUnanswered', version: unanswered.version, known: false });
          dispatch({ type: 'publishFailed', failure: { error } });
          if (!guard.isOpen()) {
            if (dirtyForm) toastLeft(t('form.left.notSaved'));
            else if (publish) warnPublishLeft(undefined); // the read failed: nothing refused
          }
          return;
        }
        if (lost && isStored(found, lost)) {
          stored = found;
          setModel(stored);
        } else if (unanswered && publishedAt(found, unanswered.version)) {
          stored = { ...stored, state: found.state, version: found.version };
          setModel(stored);
        }
        dispatch({ type: 'publishLookedUp' });
        // An earlier save without an answer stored this picture: it is used up, and nothing is wrong with it.
        if (shot.input && stored.pictureId === shot.input.pictureId) {
          shot = {};
          if (!publish && !dirtyFields) return done(stored.id!, false, stored);
        }
      }
      const input = { ...details, files: tree!, ...(shot.input ? { picture: shot.input } : {}) };
      const open = createRef.current;
      if (!stored && open && !sameContent(open.body, input)) {
        sent = true;
        await settleCreate(open);
      }
      /** Publishes with nothing to save first. */
      const publishOnly = async () => {
        saved = stored!.state !== 'published';
        const found = await sendPublish(stored!.id!, stored!.version ?? 1);
        done(stored!.id!, true, found);
      };
      // Publishing an unchanged draft (e.g. after a failed publish) is only the publish.
      if (editing && publish && !dirtyFields && !shot.input) return await publishOnly();
      // The version of the author's content (#564): a created model starts at 1, updateModel adds exactly one and the
      // processing none. Publishing it meets VERSION_CONFLICT after any other change.
      const version = stored ? (stored.version ?? 1) + 1 : 1;
      if (stored && tree) tree = filesOver(await storedTree(stored));
      const record = stored && tree ? { sent: entries, tree } : undefined;
      if (record) unsettledRef.current = [...unsettledRef.current, record];
      const over = stored;
      const put = (pictured: ModelPictureInput | undefined, from = over?.model) =>
        updateModel(
          stored!.id!,
          {
            ...details,
            version: stored!.version ?? 1,
            ...(tree ? { files: tree } : {}),
            // MOD-031: the dialog's assignment of removed areas, only with the files it was made for.
            ...(tree && areaMapping.length > 0 ? { areaMapping } : {}),
            // Without files the server is told which ones the picture was drawn from.
            ...(pictured
              ? {
                  picture: tree
                    ? pictured
                    : { ...pictured, source: { modelFileId: from!.id!, mainTextureFileId: mainFileOf(from!) } },
                }
              : {}),
          },
          { headers: { 'Idempotency-Key': crypto.randomUUID() } },
        );
      const only = editing && !dirtyFields;
      const putWithPicture = () =>
        writeWithPicture({
          shot,
          files: tree !== null,
          version: stored!.version!,
          only,
          put,
          read: () => readModel(stored!.id!),
          redraw: picture.drawFrom,
          forget: picture.forget,
          onShot: (next) => (shot = next),
        });
      const send = () =>
        putWithPicture().catch((error: unknown) => {
          // A refused save stored nothing: what earlier ones left to look for stays.
          if (!isUnanswered(error)) unsettledRef.current = unsettledRef.current.filter((held) => held !== record);
          throw error;
        });
      const sendNew = () =>
        create(input).catch((error: unknown) => {
          if (!input.picture || !refusedPicture(error, true)) throw error;
          picture.forget();
          shot = { failed: true };
          return create({ ...details, files: tree! });
        });
      /** #583: an edit without an answer that turned out to be stored counts as the finished operation. */
      const edit = async (modelId: string, over: number): Promise<Operation> => {
        const sent = { version: over, state: stored!.state, holds };
        const read = () => readStored(modelId, over, tree !== null);
        const result = await sendSave<Model, Operation>(send, read, sent, lostRef);
        if (!('processingState' in result)) return result;
        const state = sameAsStored(built, result.model) ? 'succeeded' : 'failed';
        return { state, resource: { id: modelId } } as Operation;
      };
      sent = true;
      const sending = stored ? edit(stored.id!, stored.version ?? 1) : sendNew().then((made) => made.created);
      const first = await sending.catch((error: unknown) => {
        // A draft whose picture was all there was to save, and refused, is published without it.
        if (isPictureNotSaved(error) && publish && stored!.state !== 'published') return null;
        throw error;
      });
      if (!first) return await publishOnly();
      let operation = first;
      processing = operation.state;
      if (stored) {
        accepted = true;
        // #563: the form goes on from the raised version whatever happens next; the files change only when processed.
        stored = { ...stored, ...details, version, ...(!tree && shot.input ? taken(shot.input) : {}) };
        setModel(stored);
        if (tree) dispatch({ type: 'filesUnknown', unknown: true });
      }
      operation = await ended(operation);
      processing = operation.state;
      // #646: an unchanged repeat of a create without an answer: the model it made may have been deleted since.
      if (!stored && open && operation.state === 'succeeded') {
        const id = operation.resource!.id!;
        await createdItem(createRef, () => readModel(id));
      }
      // #524: the key lasts until the create's outcome is known, not only until it is accepted: after a failed
      // processing the same key would be answered with the failed operation.
      if (!stored && TERMINAL.has(operation.state)) createRef.current = undefined;
      if (TERMINAL.has(operation.state)) unsettledRef.current = [];
      // A failed processing leaves the files as they were before this save.
      if (operation.state === 'failed') dispatch({ type: 'filesUnknown', unknown: filesUnknown });
      if (operation.state !== 'succeeded') throw operation.error ?? new Error('model-processing did not succeed');
      const sentTree = tree;
      if (sentTree) keepStored = () => void takeOver(entries, sentTree);
      const modelId = operation.resource?.id ?? stored?.id ?? '';
      if (!stored) created = modelId;
      else {
        saved = true;
        // A later save names the sent files as stored ones and sends them again only when they change once more.
        if (tree) {
          const next = toStoredTree(tree);
          const held = over?.model ? pictureAfterFiles(stored!, over.model, next, shot.input) : stored!;
          stored = { ...held, model: next };
          setModel(stored);
          dispatch({ type: 'filesUnknown', unknown: false });
        }
      }
      // A published model stays published after an update: nothing more to do.
      if (publish && stored?.state !== 'published') {
        const found = await sendPublish(modelId, version);
        if (found) return done(modelId, true, found);
      }
      done(modelId, publish);
    } catch (error) {
      dispatch({ type: 'saveStopped' });
      // The model is stored by now, without its picture: said with whatever else failed.
      if (created !== null || saved || (accepted && processing !== 'failed')) warnPicture();
      // The model of an earlier create is gone, and with it the use of these uploads: the browser still has the files.
      if (isApiError(error) && error.code === 'CREATE_STALE' && guard.isOpen()) uploads.sendAgain();
      // The files of a save without an answer are sent again, and may be processing until then.
      if (tree && lostRef.current) dispatch({ type: 'filesUnknown', unknown: true });
      dispatch({ type: 'filesFailed', failed: accepted && processing === 'failed' });
      if (!guard.isOpen()) {
        // The model is on the server, or only its publishing was asked for: the message is about publishing.
        if (created !== null || saved || (publish && !dirtyForm && model?.state !== 'published'))
          warnPublishLeft(error);
        // Publishing alone of an already published model: there was nothing to save.
        else if (publish && !dirtyForm) return;
        // #584: the edit was taken, so the details are saved; the new files are another matter.
        else if (accepted)
          toastLeft(processing === 'failed' ? t('form.left.filesFailed') : t('form.left.filesUnknown'));
        // A new model whose processing failed is removed again; while it runs, nothing is known.
        else if (processing === 'failed') toastLeft(t('form.left.notSaved'));
        else if (processing !== undefined) toastLeft(t('form.left.saveUnknown'));
        else if (isPictureNotSaved(error)) toastLeft(t('form.left.notSaved'));
        else warnNotSaved(error, sent);
      }
      const changed = changedByOthers || (isApiError(error) && error.code === 'VERSION_CONFLICT');
      if (created !== null) {
        // The model exists (a draft holding the uploads): the form goes on from it, so that a second "Publikovat" only
        // publishes and never creates it again.
        events.emit('content:changed', { kind: 'model', id: created });
        if (!guard.isOpen()) return;
        const late = typed();
        stay(asSent(created, false), late || changed);
        if (late) showToast({ tone: 'warning', title: t('form.savedEarlier') });
        if (changed) dispatch({ type: 'conflictMet', saved: true });
        else {
          dispatch({ type: 'publishFailed', failure: { error, edited: true } });
          void readPublishTarget(created, 1);
        }
      } else {
        if (accepted || saved) events.emit('content:changed', { kind: 'model', id: stored!.id! });
        if (guard.isOpen()) keepStored?.();
        if (changed) dispatch({ type: 'conflictMet', saved: accepted });
        else if (saved) {
          dispatch({ type: 'publishFailed', failure: { error, edited: accepted } });
          if (accepted && guard.isOpen()) void readPublishTarget(stored!.id!, stored!.version!);
        } else if (!stored || !(await fileGone(error, stored, tree))) setSaveError(error);
      }
    }
  }

  /**
   * After a failed publish of a saved model the form stays: the server's copy has the textures and areas of the new
   * files. Not awaited, and taken only while the form is still at that version; without it the form keeps what it sent.
   * A publish of `own` that turns out to be stored after all is taken, and nothing is said about a failure.
   */
  async function readPublishTarget(modelId: string, own: number) {
    // eslint-disable-next-line mish/no-dropped-rejection -- without the copy the form keeps what it sent
    const current = await readModel(modelId).catch(() => undefined);
    if (!current) return;
    const published = publishedAt(current, own) && model?.state !== 'published';
    setModel((held) => (published || held?.version === current.version ? current : held));
    if (!published) return;
    dispatch({ type: 'publishStored' });
  }

  function finish(modelId: string, published: boolean) {
    dropCopies(modelId);
    events.emit('content:changed', { kind: 'model', id: modelId });
    successToast(published ? t('form.savedPublished') : editing ? t('form.saved') : t('form.created'));
    guard.release(hrefs.detail(basePath, modelId));
  }

  // ---- the current version (#590, #638) ----
  /** "Zůstat", the close button or Escape: back to the button whose save met the conflict. */
  const dismissConflict = () => dispatch({ type: 'conflictDismissed', button: pressedButtonRef.current });

  // A version read starts another form; until then this one keeps its text and asks before leaving.
  async function loadCurrent() {
    dispatch({ type: 'reloadStarted' });
    const error = await reload();
    dispatch({ type: 'reloadEnded', error });
  }

  const tryPublish = () =>
    errors.length === 0 && warnings.length > 0
      ? dispatch({ type: 'publishAsked', open: true })
      : void requestSave(true);

  // The render after the take-over: the press goes on with the form as it is now.
  useEffect(() => {
    const resume = resumeRef.current;
    // A file that is still being checked or uploaded is waited for.
    if (!resume || pending > 0 || checking) return;
    resumeRef.current = undefined;
    // The author may have changed something while the server was read; a refused file is where the keyboard goes.
    if (blocked) {
      const refusedKey = errors.find((e) => e.fileKey)?.fileKey;
      if (refusedKey) focusFile(refusedKey);
      else if (errors.length > 0) input.onRefused();
    } else if (resume.publish && resume.seen && warnings.some((w) => !resume.seen!.includes(warningId(w))))
      tryPublish();
    else void requestSave(resume.publish);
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
    tryPublish,
    save,
    recheckImpact,
    loadCurrent,
    dismissConflict,
    closePublishQuestion: () => dispatch({ type: 'publishAsked', open: false }),
    /** "Uložit jako koncept" of the dialog of warnings. */
    saveDraftFromQuestion() {
      void requestSave(false);
      // #764: the dialog would give the focus back to "Publikovat", which the save disables.
      dispatch({ type: 'focusAsked', button: 'draft' });
    },
    // To the button whose press asked: pressed in the dialog of warnings, it did not have the focus.
    dismissImpact: () => dispatch({ type: 'impactDismissed', button: pressedButtonRef.current }),
    cancel: () => guard.go(editing ? hrefs.detail(basePath, model.id!) : hrefs.list(basePath)),
  };
}
