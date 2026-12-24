import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router';
import { keepPreviousData, useQueryClient } from '@tanstack/react-query';
import {
  createdItem,
  editorQueryKey,
  failureOutcome,
  isApiError,
  isUnanswered,
  nextVersion,
  publishSaved,
  sameContent,
  sendCreate,
  isServerFault,
  sendSave,
  type LostSave,
  type OpenCreate,
  useTakesLong,
} from '@mish/api-client';
import {
  createChapter,
  deleteChapter,
  getChapter,
  getGetChapterQueryKey,
  getListChaptersQueryKey,
  publishChapter,
  updateChapter,
  type Chapter,
  type ChapterInput,
  type PublishAccess as PublishAccessBody,
} from '@mish/api-client/chapters';
import { useListModelsByIds } from '@mish/api-client/models';
import { useListQuizzes, type QuickQuizPage } from '@mish/api-client/quizzes';
import { areaExists, buildOutline, type AreaRef, type ChapterContent } from '@mish/content';
import { useFlag } from '@mish/flags/web';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemoteAppProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { CheckPanel, type CheckItem } from '@mish/ui/check-panel';
import { LeaveGuardDialog, useLeaveGuard } from '@mish/ui/leave-guard';
import { revealNotice, SaveBar } from '@mish/ui/save-bar';
import { LocalDraftOffer, useLocalDraft } from '@mish/ui/local-draft';
import { Notification, LazySection, lazyRetry, LazyDialog, useFailureFocus } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { TextField } from '@mish/ui/text-field';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import type { AreaLinkTarget, ContentEditorHandle } from './adapter';
import { AreaLinkDialog } from './AreaLinkDialog';
import { areaCatalog } from './areas';
import { ContentEditor } from './content';
import { useChapterImages } from '../common/useChapterImages';
import { findingText } from './findingText';
import {
  activeAreas,
  areaAt,
  checkEditor,
  hasErrors,
  mainAreasOf,
  mainAreasToSave,
  serverFindings,
  subchapterModelsToSave,
  subchapterTitles,
  type EditorFinding,
  type MainAreas,
} from './findings';
import { ModelPicker, type PickerTarget } from '../common/ModelPicker';
// PV-12 (#52, R93): "Importovat z Moodle" into this chapter opens the listing's import dialog with the chapter as the
// target, through the listing's own lazy import: the same chunk, no new one.
import { MoodleImportDialog } from '../import/ImportAction';
import { ModelsPanel, modelRowId } from './ModelsPanel';
import { useMissingTargets } from './useLinkTargets';
import {
  DEFAULT_CHOICE,
  publishAccess,
  type ChoiceProblem,
  type PublishChoice,
  type PublishFailure,
} from '../access/publish-choice';
import type { LostRestore } from './History';
import styles from './Editor.module.css';

// The student preview (content renderer, reading steps, the scene) is downloaded when the teacher first asks for it, not
// with the editor (#234: @mish/content/react is shared JavaScript on the route's first load).
const StudentPreview = lazyRetry(() =>
  import('./StudentPreview').then((module) => ({ default: module.StudentPreview })),
);
// "Komu kapitolu zpřístupnit" (#248): the pickers and date fields load with the publish dialog of a draft.
const PublishAccess = lazyRetry(() => import('../access/PublishAccess'));
// PV-13 (#54): the version history and the conflict's differences load when the teacher asks for them, as ONE chunk
// (History.tsx re-exports ConflictDiff): every chunk costs the chapters remoteEntry a hash entry, and it has ~160 B left.
// Neither the editor's first load nor the entry grows.
const History = lazyRetry(() => import('./History').then((module) => ({ default: module.History })));
const ConflictDiff = lazyRetry(() => import('./History').then((module) => ({ default: module.ConflictDiff })));
/** The delete dialog names at most this many linked quizzes, then "a N dalších". */
const QUIZZES_NAMED = 10;

const EMPTY: ChapterContent = { blocks: [] };
const MODELS_ANCHOR = 'modely-podkapitol';

type Intent = 'draft' | 'publish';
type Open = null | 'publish' | 'conflict' | 'delete' | 'history' | 'import';

/** What the local draft keeps of the editor (R57): the fields the teacher edits, in the form the editor holds them. */
export interface ChapterDraftBody {
  name: string;
  description: string;
  mainModelId: string | null;
  subModels: Record<string, string>;
  /** Missing in a draft stored before the field: the chapter's own are kept. */
  mainAreas?: MainAreas;
  content: ChapterContent;
}

export interface ChapterEditorProps extends RemoteAppProps {
  /** The chapter to edit; absent on /chapters/new. */
  chapter?: Chapter;
  /** The readers chosen for an earlier publish of this chapter that did not end well. */
  choice?: PublishChoice | null;
  /**
   * Reads the chapter again (after "Kapitola se mezitím změnila"); the page then starts from the new version. Resolves
   * whether the read succeeded: after a failure the editor stays as it is and says so.
   */
  reload: () => Promise<boolean>;
  /** Started from the version that `reload` read: the notice says so and takes the focus. */
  reloaded?: boolean;
  /**
   * Held by the page: the `data-opens` of the button whose dialog made a new version. The editor started from that
   * version gives it the keyboard.
   */
  openerRef?: RefObject<string | undefined>;
  /** A new chapter was saved and the editor stays: the page then keeps it under the chapter's edit address. */
  onCreated: (id: string) => void;
}

const sameModels = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);

/**
 * The chapter editor (#25, #48, #49, #50, boards KEditor and KStavy): name and description, the content in the
 * rich-text editor (adapter.ts), Kontrola from the server's own check, the subchapter models, "Náhled pro studenty",
 * and saving as a draft or publishing with the warnings asked about first. Conflicts (CH-023), leaving with unsaved
 * changes and deleting each have their dialog.
 */
export function ChapterEditor(props: ChapterEditorProps) {
  // "Obnovit" starts the form again from the stored draft (the rich-text editor reads its document only at start).
  const [restored, setRestored] = useState<{ body: ChapterDraftBody; n: number } | null>(null);
  // What the server holds after a save that left the editor open (with later changes unsaved).
  const [saved, setSaved] = useState<Chapter>();
  // All outlive "Obnovit": the version saved for a publish whose result is unknown, a save and a create without an
  // answer.
  const createRef = useRef<OpenCreate<ChapterInput>>(undefined);
  const unknownRef = useRef<number>(undefined);
  const lostRef = useRef<LostSave<Chapter>>(undefined);
  const restoreRef = useRef<LostRestore>(undefined);
  const chapter = saved ?? props.chapter;
  return (
    <ChapterEditorForm
      key={restored?.n ?? 0}
      {...props}
      {...(chapter ? { chapter } : null)}
      reloaded={props.reloaded === true && !restored}
      stayed={saved !== undefined}
      onStay={setSaved}
      unknownRef={unknownRef}
      lostRef={lostRef}
      restoreRef={restoreRef}
      createRef={createRef}
      restored={restored?.body}
      onRestore={(body) => setRestored({ body, n: (restored?.n ?? 0) + 1 })}
    />
  );
}

interface FormProps extends ChapterEditorProps {
  restored: ChapterDraftBody | undefined;
  onRestore: (body: ChapterDraftBody) => void;
  stayed: boolean;
  onStay: (saved: Chapter) => void;
  unknownRef: RefObject<number | undefined>;
  lostRef: RefObject<LostSave<Chapter> | undefined>;
  restoreRef: RefObject<LostRestore | undefined>;
  createRef: RefObject<OpenCreate<ChapterInput> | undefined>;
}

/** What a save sends and a stored chapter holds of it. */
const savedFields = (c: Chapter) => ({
  name: c.name,
  description: c.description ?? null,
  content: c.content,
  mainModelId: c.mainModelId,
  subchapterModels: c.subchapterModels ?? [],
  mainAreas: c.mainAreas ?? [],
});

/** 413 on save: the request was over the limit (the gateway's answer, whatever its code): the chapter is too large. */
const tooLargeOnSave = (error: unknown) => isApiError(error) && error.status === 413;
/**
 * 403 on saving a stored chapter: the right to edit it is gone (ADR 0010 R106, T-B7-15: a co-author whose right was
 * taken away, or a chapter that changed hands). The form keeps the text, so the sentence says so.
 */
const forbiddenOnSave = (error: unknown) => isApiError(error) && error.status === 403;

function ChapterEditorForm(props: FormProps) {
  const { Page, basePath, events, chapter, reload, reloaded, restored, onRestore, openerRef } = props;
  const { stayed, onStay, onCreated, unknownRef, lostRef, restoreRef, createRef } = props;
  const { t } = useTranslation('chapters');
  const navigate = useNavigate();
  const format = useFormat();
  const viewer = useViewer();
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const moodleImport = useFlag('chapters.moodle-import');
  const baseId = useId();
  const editing = chapter !== undefined;
  // ADR 0010 O1 (#394): a co-author saves the content (and a published chapter stays published), but never publishes or
  // deletes it; those buttons exist only for whoever manages the chapter. The API decides anyway.
  const manages = !editing || viewer.canManage(chapter);
  const published = chapter?.state === 'published';

  const initialModels = useMemo(
    () => Object.fromEntries((chapter?.subchapterModels ?? []).map((s) => [s.headingBlockId, s.modelId])),
    [chapter],
  );
  const initialAreas = useMemo(() => mainAreasOf(chapter?.mainAreas ?? []), [chapter]);
  const storedContent = useMemo(() => (chapter?.content as ChapterContent | undefined) ?? EMPTY, [chapter]);
  // A restored draft is unsaved work: the form starts from it and counts as changed.
  // Read once: a save that leaves the editor open must not start the rich-text editor again.
  const [initialContent] = useState(() => restored?.content ?? storedContent);
  const initialImages = useChapterImages(initialContent);
  const [name, setName] = useState(restored?.name ?? chapter?.name ?? '');
  const [description, setDescription] = useState(restored?.description ?? chapter?.description ?? '');
  const [mainModelId, setMainModelId] = useState<string | null>(
    restored ? restored.mainModelId : (chapter?.mainModelId ?? null),
  );
  const [subModels, setSubModels] = useState<Record<string, string>>(restored?.subModels ?? initialModels);
  const [mainAreas, setMainAreas] = useState<MainAreas>(restored?.mainAreas ?? initialAreas);
  const shownAreas = useMemo(() => activeAreas(mainAreas), [mainAreas]);
  const [areaPick, setAreaPick] = useState<{ key: string; row: string; modelId: string }>();
  const [raw, setRaw] = useState<ChapterContent>(initialContent);
  const [contentChanged, setContentChanged] = useState(restored !== undefined);
  const [knownTitles, setKnownTitles] = useState<Record<string, string>>(() => subchapterTitles(initialContent));
  const [pickedNames, setPickedNames] = useState<Record<string, string>>({});

  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [open, setOpen] = useState<Open>(null);
  // #248, CRS-023: who a draft is published for (all signed-in by default), chosen in the publish dialog.
  // A refused publish starts from the refused choice, never silently from "all signed-in" (DEVCR MAJOR-2).
  const [choice, setChoice] = useState<PublishChoice>(props.choice ?? DEFAULT_CHOICE);
  const [choiceProblem, setChoiceProblem] = useState<ChoiceProblem | null>(null);
  // Why the last publish was refused, repeated in the dialog until the choice changes.
  const [refusal, setRefusal] = useState<string | null>(null);
  // "Selected" while a direct "all signed-in" grant exists would be refused (409): not confirmable (PublishAccess says why).
  // Until the form of readers is there and says otherwise: nothing is published that was not shown (#527).
  const [choiceBlocked, setChoiceBlocked] = useState(true);
  const [picker, setPicker] = useState<(PickerTarget & { headingId: string | null }) | null>(null);
  const [areaRequest, setAreaRequest] = useState<{ current: AreaRef | null } | undefined>(undefined);
  const [saving, setSaving] = useState<Intent | 'delete' | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [refused, setRefused] = useState<EditorFinding[]>([]);
  const [saveError, setSaveError] = useState<unknown>(null);
  // Which request `saveError` came from: only a refused save of the content gets the "no right to edit" sentence
  // (#394); a refused delete keeps the problem's own text. 'unknown': the chapter may be deleted all the same (#638).
  const [failedDelete, setFailedDelete] = useState<false | 'failed' | 'unknown'>(false);
  // The chapter is saved and publishing it failed or was refused.
  const [failure, setFailure] = useState<PublishFailure>();
  // The button the conflict dialog gives the focus back to: a new object for each return.
  const conflictFromRef = useRef('main');
  const [returnFocus, setReturnFocus] = useState<{ to: string }>();
  const [reloadFailed, setReloadFailed] = useState<object>();
  const [reloading, setReloading] = useState(false);
  /** Counts the changes of the content. */
  const editsRef = useRef(0);
  const [editorFailed, setEditorFailed] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  // The conflict dialog is about a publish of the saved chapter `id`: someone else changed it since, or its result is
  // unknown.
  const [unsettled, setUnsettled] = useState<{ id: string; unknown: boolean } | null>(null);
  // The conflict dialog may promise the unsaved text: it is stored.
  const [kept, setKept] = useState(false);
  // Nothing was sent: after an unknown publish the chapter turned out to be published or changed.
  const [moved, setMoved] = useState(false);
  const editorRef = useRef<ContentEditorHandle>(null);
  const blockedRef = useRef<HTMLDivElement>(null);
  const publishFailedRef = useRef<HTMLDivElement>(null);
  const restoredRef = useRef<HTMLDivElement>(null);
  const reloadedRef = useRef<HTMLDivElement>(null);
  const reloadFailedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reloaded) reloadedRef.current?.focus();
  }, [reloaded]);
  useEffect(() => {
    if (reloadFailed) reloadFailedRef.current?.focus();
  }, [reloadFailed]);
  // The conflict dialog opens after a request, while its button was disabled: the dialog has nothing to return to.
  useEffect(() => {
    if (returnFocus) document.querySelector<HTMLElement>(`[data-opens="${returnFocus.to}"]`)?.focus();
  }, [returnFocus]);
  useEffect(() => {
    const to = openerRef?.current;
    if (!to) return;
    openerRef.current = undefined;
    // Not from something in use: an import finished in the background may start the editor again at any time.
    if (document.activeElement === document.body) setReturnFocus({ to });
  }, [openerRef]);
  // The button that had the focus is gone or was disabled meanwhile: the notice takes it instead of <body>.
  useEffect(() => {
    if (failure) publishFailedRef.current?.focus();
  }, [failure]);
  useEffect(() => {
    if (restored) restoredRef.current?.focus();
  }, [restored]);

  // The chapter's models in one request (R25): names for the rows, area CSVs for links and the check, the preview.
  const modelIds = useMemo(
    () => [...new Set([...(mainModelId ? [mainModelId] : []), ...Object.values(subModels)])],
    [mainModelId, subModels],
  );
  const models = useListModelsByIds(
    { ids: modelIds },
    { query: { enabled: modelIds.length > 0, placeholderData: keepPreviousData } },
  );
  const loadedModels = useMemo(() => (modelIds.length > 0 ? (models.data ?? []) : []), [modelIds, models.data]);
  // CH-009 (PV-13): the delete dialog names the quizzes that detach from the chapter (they stay), asked when it opens.
  const linkedQuizzes = useListQuizzes(
    { chapterId: chapter?.id ? [chapter.id] : [], page: 0, size: QUIZZES_NAMED, sortBy: 'name', sortDir: 'asc' },
    { query: { enabled: open === 'delete' && Boolean(chapter?.id) } },
  );
  const catalog = useMemo(() => areaCatalog(loadedModels), [loadedModels]);
  const areasReady = modelIds.length === 0 || (models.isSuccess && !models.isPlaceholderData);
  const modelName = useCallback(
    (id: string) => loadedModels.find((m) => m.id === id)?.name ?? pickedNames[id],
    [loadedModels, pickedNames],
  );
  // #426: a model is "not available" only once the lookup that asked for it has answered (or failed) without it. Until
  // then (the first load, or a new lookup after the form started again, e.g. after a Moodle import) its name is loading.
  // Placeholder data (the previous ids' answer, kept while a new lookup runs) is not an answer for the new ids.
  // An id the lookup never asks for (the query is off with no ids) cannot wait for it: it is not available.
  const namesSettled = models.isError || (models.isSuccess && !models.isPlaceholderData);
  const nameOf = useCallback(
    (id: string) =>
      modelName(id) ??
      (!namesSettled && modelIds.includes(id) ? t('editor.models.loading') : t('editor.models.unknown')),
    [modelName, namesSettled, modelIds, t],
  );

  // #426: the saved subchapter models the form no longer has (the teacher removed them) are not in the lookup above;
  // the restore warning names them, so they get their own lookup while the history is open. At most 20 (CH-029, the
  // batch's limit); the lookup above stays the form's models only (areas, preview, one request per chapter).
  const savedOnlyIds = useMemo(
    () =>
      open === 'history' && chapter
        ? [...new Set([chapter.mainModelId!, ...(chapter.subchapterModels ?? []).map((s) => s.modelId)])]
            .filter((id) => !modelIds.includes(id))
            .slice(0, 20)
        : [],
    [open, chapter, modelIds],
  );
  const savedOnly = useListModelsByIds({ ids: savedOnlyIds }, { query: { enabled: savedOnlyIds.length > 0 } });
  const savedOnlySettled = savedOnly.isError || savedOnly.isSuccess;
  const savedNameOf = useCallback(
    (id: string) =>
      modelIds.includes(id)
        ? nameOf(id)
        : (savedOnly.data?.find((m) => m.id === id)?.name ??
          pickedNames[id] ??
          (!savedOnlySettled && savedOnlyIds.includes(id) ? t('editor.models.loading') : t('editor.models.unknown'))),
    [modelIds, nameOf, savedOnly.data, pickedNames, savedOnlySettled, savedOnlyIds, t],
  );

  // The last document the schema accepted: the rows and the preview keep showing it while a block is being fixed.
  // (Adjusted while rendering, React's pattern for state derived from a changed value: no effect, no extra commit.)
  const [lastGood, setLastGood] = useState<ChapterContent>(initialContent);
  // CH-035: the targets of the internal links of that document that do not exist (looked up once per target).
  const missingTargets = useMissingTargets(lastGood);

  const check = useMemo(
    () =>
      checkEditor({
        title: name,
        raw,
        mainModelId,
        subchapterModels: subModels,
        mainAreas,
        areas: catalog.index,
        areasReady,
        knownTitles,
        missingTargets,
      }),
    [name, raw, mainModelId, subModels, mainAreas, catalog.index, areasReady, knownTitles, missingTargets],
  );
  if (check.content && check.content !== lastGood) setLastGood(check.content);
  const rows = useMemo(() => buildOutline(lastGood).subchapters.map((s) => ({ id: s.id, title: s.title })), [lastGood]);

  const findings = check.findings;
  const errors = findings.filter((f) => f.severity === 'error');
  const warnings = findings.filter((f) => f.severity === 'warning');
  const areaName = (modelId: string, textureId: string, areaId: string) =>
    catalog.choices.find((c) => c.modelId === modelId && c.textureId === textureId && c.areaId === areaId)?.areaName ??
    t('editor.mainArea.unknown');
  const sentence = (f: EditorFinding) => findingText(t, f, nameOf, areaName);

  const rowName = (key: string) => {
    if (key === '') return t('editor.models.intro');
    const index = rows.findIndex((r) => r.id === key);
    const title = (index < 0 ? knownTitles[key] : rows[index]!.title) || t('editor.models.untitled');
    return index < 0 ? title : t('editor.models.row', { number: index + 1, title });
  };

  /**
   * A change of the default model or a subchapter's (CH-050): an area of a model no longer shown is kept out of the
   * chapter until its model is shown again, the row gets another one, or the chapter is saved.
   */
  function changeModels(nextMain: string | null, nextSub: Record<string, string>) {
    const shown = (key: string, main: string | null, own: Record<string, string>) =>
      Object.hasOwn(own, key) ? own[key]! : main;
    const at = 1 + Math.max(0, ...Object.values(mainAreas).map((area) => area.dropped?.at ?? 0));
    const next = Object.entries(mainAreas).map(([key, { textureId, areaId, dropped }]) => {
      const area = { textureId, areaId };
      const modelId = dropped?.modelId ?? shown(key, mainModelId, subModels);
      if (modelId === null || modelId === shown(key, nextMain, nextSub)) return [key, area] as const;
      const kept = dropped ?? {
        modelId,
        own: Object.hasOwn(subModels, key),
        to: Object.hasOwn(nextSub, key) ? nextSub[key] : undefined,
        at,
        name: areaName(modelId, textureId, areaId),
      };
      return [key, { ...area, dropped: kept }] as const;
    });
    setMainAreas(Object.fromEntries(next));
    setMainModelId(nextMain);
    setSubModels(nextSub);
    setRefused([]);
  }

  // Areas of deleted headings are not listed: there is no row to give them back to.
  const droppedAreas = Object.entries(mainAreas).flatMap(([key, { dropped }]) =>
    dropped && (key === '' || rows.some((row) => row.id === key)) ? [{ key, dropped }] : [],
  );

  /**
   * "Vrátit zpět": takes back the changes of model that cost the listed areas, and nothing else. A model chosen for a
   * subchapter since then stays. A subchapter that had no model of its own gets its area back through the default one,
   * which goes back to what it was at the first such drop. An area this cannot bring back stays listed; `back` is the
   * first row it does bring back, and none means there is nothing to offer.
   */
  function undoPlan() {
    // A Map: a heading id may be the name of an object member (`__proto__`).
    const own = new Map(Object.entries(subModels));
    const untouched = droppedAreas.filter(({ key, dropped }) => own.get(key) === dropped.to);
    const byDefault = untouched.filter((a) => !a.dropped.own).sort((a, b) => a.dropped.at - b.dropped.at)[0];
    const main = byDefault?.dropped.modelId ?? mainModelId;
    for (const { key, dropped } of untouched) {
      if (dropped.own) own.set(key, dropped.modelId);
      else if (dropped.modelId === main) own.delete(key);
    }
    const back = droppedAreas.find(({ key, dropped }) => (own.get(key) ?? main) === dropped.modelId)?.key;
    return back === undefined ? undefined : { back, run: () => changeModels(main, Object.fromEntries(own)) };
  }

  function changeArea(key: string, area: AreaRef | null) {
    const rest = Object.fromEntries(Object.entries(mainAreas).filter(([k]) => k !== key));
    setMainAreas(area ? { ...rest, [key]: { textureId: area.textureId, areaId: area.areaId } } : rest);
    setRefused([]);
  }

  const changed =
    contentChanged ||
    name !== (chapter?.name ?? '') ||
    description !== (chapter?.description ?? '') ||
    mainModelId !== (chapter?.mainModelId ?? null) ||
    !sameModels(subModels, initialModels) ||
    !sameContent(mainAreas, initialAreas);
  const dirty = saving === null && changed;
  // #715: a delete loses nothing; any other save on its way is unsaved work until the server has answered.
  const sending = saving !== null && saving !== 'delete';
  const guard = useLeaveGuard(dirty, navigate, sending, open !== null);
  const takesLong = useTakesLong(sending);
  // #638: after a save that failed, back to the pressed button (the content's `data-opens`).
  useFailureFocus(
    saveError,
    () => document.querySelector<HTMLElement>(`[data-opens="${conflictFromRef.current}"]`),
    guard.pending !== null,
  );

  // The local draft (R57, NAV-007): written every five seconds while there are unsaved changes, offered on the next start.
  const startBody = useMemo<ChapterDraftBody>(
    () => ({
      name: chapter?.name ?? '',
      description: chapter?.description ?? '',
      mainModelId: chapter?.mainModelId ?? null,
      subModels: initialModels,
      mainAreas: initialAreas,
      content: storedContent,
    }),
    [chapter, initialModels, initialAreas, storedContent],
  );
  const draftBody = useMemo<ChapterDraftBody>(
    () => ({ name, description, mainModelId, subModels, mainAreas, content: raw }),
    [name, description, mainModelId, subModels, mainAreas, raw],
  );
  const localDraft = useLocalDraft<ChapterDraftBody>({
    sub: viewer.user?.id,
    kind: 'chapter',
    id: chapter?.id,
    server: chapter
      ? { version: chapter.version ?? 1, updated: chapter.updated ? Date.parse(chapter.updated) : null }
      : undefined,
    start: startBody,
    current: draftBody,
    // Kept while the save runs: the author may leave, and the save may fail (#584).
    dirty: changed,
    offerEnabled: restored === undefined && !stayed,
    // A draft without main areas (stored before the field) keeps the chapter's, so it is compared with them.
    equals: (a, b) => sameContent({ mainAreas: initialAreas, ...a }, { mainAreas: initialAreas, ...b }),
    openCreate: createRef,
    onRestore,
  });

  /** #756: what was typed just before is the page's first, so that it is stored beside the restored text. */
  const restoreLocalDraft = () => {
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- restore() reads what the page holds: the text goes first
    flushSync(() => editorRef.current?.flush());
    localDraft.restore();
  };

  const onContentChange = useCallback(
    (content: ChapterContent) => {
      setRaw(content);
      // Remember every subchapter title seen, so a deleted heading's model warning can still name it.
      const titles = subchapterTitles(content);
      setKnownTitles((known) =>
        Object.entries(titles).every(([k, v]) => known[k] === v) ? known : { ...known, ...titles },
      );
      if (content !== initialContent) {
        editsRef.current++;
        setContentChanged(true);
      }
      setRefused([]);
    },
    [initialContent],
  );
  const onContentPending = useCallback(() => setContentChanged(true), []);
  const onAreaLinkRequest = useCallback((current: AreaRef | null) => setAreaRequest({ current }), []);
  const onEditorError = useCallback(() => setEditorFailed(true), []);

  const goToBlock = (blockId: string, areaLink?: AreaLinkTarget) => {
    setMode('edit');
    editorRef.current?.focusBlock(blockId, areaLink);
  };
  /** A broken area link's finding selects that link, so the area link shortcut can fix it (#390, CH-039). */
  const brokenLinkOf = (f: EditorFinding): AreaLinkTarget | undefined => {
    if (f.code !== 'AREA_LINK_MISSING') return undefined;
    const { text, modelId, textureId, areaId } = f.params ?? {};
    return typeof text === 'string' &&
      typeof modelId === 'string' &&
      typeof textureId === 'string' &&
      typeof areaId === 'string'
      ? { text, area: { modelId, textureId, areaId } }
      : undefined;
  };
  // #443: "Zahodit" unmounts the offer with the focused button; the keyboard goes on in the name field (the first input of
  // the form), or, while the student preview hides the form, on the preview toggle ("Zpět k úpravám").
  const sectionsRef = useRef<HTMLDivElement>(null);
  const discardLocalDraft = () => {
    localDraft.discard();
    const sections = sectionsRef.current;
    const to =
      sections && !sections.hidden
        ? sections.querySelector('input')
        : document.getElementById(`${baseId}-preview-toggle`);
    to?.focus();
    // A narrow bar keeps the preview toggle in its menu: the menu's button takes the keyboard instead (#660).
    if (to && document.activeElement !== to)
      document.querySelector<HTMLElement>('[data-mish-save-bar] [aria-haspopup="menu"]')?.focus();
  };
  const goToModels = () => document.getElementById(`${baseId}-${MODELS_ANCHOR}`)?.focus();
  const checkItem = (f: EditorFinding, index: number): CheckItem => {
    const modelLink =
      f.code === 'SUBCHAPTER_WITHOUT_MODEL' || f.code === 'CHAPTER_MAIN_MODEL_MISSING'
        ? { label: t('editor.check.assign'), onPress: goToModels }
        : undefined;
    const blockLink = f.blockId
      ? // eslint-disable-next-line react-hooks/refs -- the editor is reached on press, not during render
        { label: t('editor.check.goTo'), onPress: () => goToBlock(f.blockId!, brokenLinkOf(f)) }
      : undefined;
    // CH-051: a lost main area is fixed at the subchapter's row, not in its text.
    const areaLink =
      f.code === 'MAIN_AREA_MISSING'
        ? {
            label: t('editor.check.goTo'),
            onPress: () => {
              setMode('edit');
              requestAnimationFrame(() =>
                document.getElementById(modelRowId(`${baseId}-${MODELS_ANCHOR}`, f.blockId ?? ''))?.focus(),
              );
            },
          }
        : undefined;
    const link = modelLink ?? areaLink ?? blockLink;
    return {
      id: `${f.severity}-${f.code}-${f.blockId ?? ''}-${index}`,
      severity: f.severity,
      text: sentence(f),
      ...(link ? { link } : {}),
    };
  };
  // eslint-disable-next-line react-hooks/refs -- as above: checkItem only builds the handler
  const items: CheckItem[] = [...refused, ...findings].map(checkItem);
  if (areasReady && !findings.some((f) => f.code === 'AREA_LINK_MISSING' || f.code === 'MAIN_AREA_MISSING'))
    items.push({ id: 'areas-ok', severity: 'ok', text: t('editor.check.areasOk') });
  if (!areasReady) items.push({ id: 'areas-checking', severity: 'ok', text: t('editor.check.checkingAreas') });

  /** The freshest document: asked from the editor (its last change may not have reached `raw` yet). */
  async function currentCheck() {
    const latest = editorRef.current ? await editorRef.current.save() : raw;
    setRaw(latest);
    return checkEditor({
      title: name,
      raw: latest,
      mainModelId,
      subchapterModels: subModels,
      mainAreas,
      areas: catalog.index,
      areasReady,
      knownTitles,
      missingTargets,
    });
  }

  async function requestSave(intent: Intent) {
    setSaveError(null);
    const latest = await currentCheck();
    if (hasErrors(latest.findings) || !latest.content || !areasReady) {
      setBlocked(true);
      // The alert takes the focus, so a keyboard and screen-reader user lands on what to fix.
      requestAnimationFrame(() => blockedRef.current?.focus());
      return;
    }
    setBlocked(false);
    // A draft is published through the dialog that asks who reads it (#248); a published chapter only when it has
    // warnings (its readers do not change by saving).
    if (intent === 'publish' && (!published || latest.findings.some((f) => f.severity === 'warning'))) {
      setChoiceProblem(null);
      setOpen('publish');
      return;
    }
    await save(intent, latest.content);
  }

  /** The version the next write or delete of the stored chapter starts from. */
  const writeVersion = () =>
    nextVersion(() => getChapter(chapter!.id!), chapter!.version, unknownRef.current, lostRef.current);

  const fields = [name, description, mainModelId, subModels, mainAreas];
  const fieldsRef = useRef(fields);
  useEffect(() => {
    fieldsRef.current = fields;
  });

  async function save(intent: Intent, content: ChapterContent, access?: PublishAccessBody) {
    setOpen(null);
    setSaving(intent);
    // A new save: what is said about an earlier publish no longer holds.
    setFailure(undefined);
    conflictFromRef.current = intent === 'draft' ? 'draft' : 'main';
    const edits = editsRef.current;
    // What a change of model kept out before this save is left out of it for good.
    const forgotten = new Set(Object.values(mainAreas).flatMap((area) => area.dropped ?? []));
    const typed = async () => {
      // The last key strokes may not have been reported yet.
      await editorRef.current?.save();
      return editsRef.current !== edits || fieldsRef.current.some((value, i) => value !== fields[i]);
    };
    // The chosen readers stay with the history entry, so a form read again never preselects all signed-in instead.
    if (editing && access)
      void navigate(hrefs.edit(basePath, chapter.id!), { replace: true, state: { publishChoice: choice } });
    const body: ChapterInput = {
      name: name.trim(),
      description: description.trim() === '' ? null : description.trim(),
      content,
      mainModelId: mainModelId!,
      subchapterModels: subchapterModelsToSave(content, subModels),
      mainAreas: mainAreasToSave(content, mainAreas),
    };
    /**
     * For an editor that goes: stores what was typed while saving as unsaved work of the saved chapter, so that the
     * chapter offers it on its next opening. Without typing, or when that does not work, the local record goes.
     */
    const keepTyped = async () => {
      const kept = (await typed()) && (await localDraft.keep({ id, version }));
      if (!kept) localDraft.clear();
      return kept;
    };
    let id = chapter?.id ?? '';
    // Whatever the save ends with (stored, a conflict, no answer), the other pages' copies are old.
    dropCopies(id);
    let stored: Chapter | undefined;
    let version = 0;
    // What the text is stored over; a new chapter has none until its create is known.
    let target = chapter;
    // The chapter an earlier create without an answer turned out to have made, with older text (#646).
    let found: Chapter | undefined;
    const keepText = () => (found ? localDraft.keep({ id, version: found.version! }) : localDraft.keep());
    // #715: the text is in the browser before the request leaves it.
    localDraft.writeNow({ name, description, mainModelId, subModels, mainAreas, content });
    // False while only the read before the write runs.
    let sent = !editing;
    try {
      if (!target) {
        const first = await sendCreate(
          (input, key) => {
            // The local draft takes the open create along: a reload, or a new form, repeats it instead of creating.
            void localDraft.keep();
            return createChapter(input, { headers: { 'Idempotency-Key': key } });
          },
          body,
          createRef,
          getChapter,
        );
        id = first.created.id ?? '';
        version = first.created.version ?? 1;
        const read = first.repeated ? await createdItem(createRef, () => getChapter(id)) : undefined;
        createRef.current = undefined;
        if (sameContent(first.body, body)) stored = first.created;
        else {
          // Over the version the create made: a later change by someone else is a conflict.
          target = found = { ...read!, version };
          sent = true;
          if (guard.isOpen()) {
            setContentChanged(true);
            goOn(found);
          }
        }
      }
      if (target) {
        const { version: over, state } = target;
        const from = found ? over! : await writeVersion();
        sent = true;
        stored = await sendSave(
          () => updateChapter(id, { ...body, version: from }),
          () => getChapter(id),
          { version: from, state, holds: (saved) => sameContent(savedFields(saved), body) },
          lostRef,
        );
        unknownRef.current = undefined;
        version = stored.version ?? 1;
      }
      stored = stored!;
      let current = stored;
      // A published chapter stays published after an update (chapter.yaml updateChapter): nothing more to do.
      if (intent === 'publish' && !published) {
        const outcome = await publishSaved(
          () => publishChapter(id, { version, ...(access ? { access } : {}) }),
          () => getChapter(id),
          version,
        );
        if (outcome !== 'published') {
          // A new chapter goes on under its edit address.
          await typed();
          if (!guard.isOpen()) await keepTyped();
          else if (!editing) stay(stored, edits, forgotten);
          return publishUnsettled(id, version, outcome === 'unknown');
        }
        current = { ...stored, state: 'published', version: version + 1 };
      }
      if ((await typed()) && guard.isOpen()) {
        stay(current, edits, forgotten);
        const title = intent === 'publish' ? t('editor.toast.publishedEarlier') : t('editor.toast.savedEarlier');
        return showToast({ tone: 'warning', title });
      }
      finish(id, intent === 'publish' ? 'published' : editing ? 'saved' : 'created', await keepTyped());
    } catch (error) {
      setSaving(null);
      if (stored) {
        // Deleted since the save: the edit page reads it again from nothing and says so.
        const gone = isApiError(error) && error.status === 404;
        const late = await typed();
        // The chapter is stored, only publishing failed (or was refused): the editor goes on from the stored version and
        // says what is left (a second save from the old one would hit VERSION_CONFLICT or a duplicate).
        if (guard.isOpen() && !gone) {
          stay(stored, edits, forgotten);
          setRefusal(publishRefusalText(error));
          setFailure({ problem: publishRefusalText(error) });
          if (late) showToast({ tone: 'warning', title: t('editor.toast.savedEarlier') });
          return;
        }
        void invalidate(id);
        if (gone) {
          localDraft.clear({ offered: true });
          // The page keeps a form whose copy it still holds, so that copy goes; only this editor's (#574).
          const copy = editorQueryKey(getGetChapterQueryKey(id));
          if (guard.isOpen()) void queryClient.resetQueries({ queryKey: copy });
        } else await keepTyped();
        // #574: the editor was left meanwhile; the author stays where they are.
        if (!guard.isOpen())
          return showToast({
            tone: 'warning',
            title: gone ? t('editor.left.gone') : t('editor.publishFailed.title'),
            description: body.name,
          });
        guard.release(hrefs.edit(basePath, id), undefined, true);
      } else if (!guard.isOpen()) {
        // #584: nothing on screen shows the failure any more. Without an answer the chapter may be saved all the same.
        const title = !sent
          ? t('editor.left.notSaved')
          : !isApiError(error) || isUnanswered(error)
            ? t('editor.left.saveUnknown')
            : error.code === 'VERSION_CONFLICT'
              ? t('editor.left.saveConflict')
              : t('editor.left.notSaved');
        const kept = await keepText();
        const text = kept ? t('editor.left.draft', { name: body.name }) : body.name;
        showToast({ tone: 'warning', title, description: text });
      } else if (isApiError(error) && error.code === 'VERSION_CONFLICT')
        await openConflict(null, !sent, found ? keepText : undefined);
      else if (isApiError(error) && error.status === 422 && error.errors?.length) {
        setRefused(serverFindings(error.errors, content, body.mainAreas));
        setFailedDelete(false);
        setSaveError(error);
        setBlocked(true);
        requestAnimationFrame(() => blockedRef.current?.focus());
      } else {
        setFailedDelete(false);
        setSaveError(error);
      }
    }
  }

  /**
   * The editor stays open: the saved version is the stored state, what was typed since is unsaved. A new chapter takes
   * the address of its edit page.
   */
  function stay(saved: Chapter, edits: number, forgotten: ReadonlySet<unknown>) {
    setMainAreas((areas) =>
      Object.fromEntries(Object.entries(areas).filter(([, area]) => !(area.dropped && forgotten.has(area.dropped)))),
    );
    setContentChanged(editsRef.current !== edits);
    goOn(saved);
    setSaving(null);
  }

  /** The form goes on over the stored chapter; a new one takes the address of its edit page. */
  function goOn(saved: Chapter) {
    void invalidate(saved.id!, true);
    events.emit('content:changed', { kind: 'chapter', id: saved.id! });
    onStay(saved);
    if (editing) return;
    onCreated(saved.id!);
    const state = { ...SAME_PAGE_STATE, publishChoice: choice };
    guard.replace(hrefs.edit(basePath, saved.id!), state);
  }

  /** The chapter is saved; publishing met someone else's change, or its result could not be read. */
  async function publishUnsettled(id: string, version: number, unknown: boolean) {
    void invalidate(id, true);
    events.emit('content:changed', { kind: 'chapter', id });
    setSaving(null);
    if (unknown) unknownRef.current = version;
    if (!guard.isOpen()) {
      // Unknown also when the chapter was deleted meanwhile, so nothing says it is saved.
      const title = unknown ? t('editor.publishUnknown.title') : t('editor.publishConflict.title');
      return showToast({ tone: 'warning', title, description: name.trim() });
    }
    await openConflict({ id, unknown });
  }

  function closeConflict() {
    setOpen(null);
    setReturnFocus({ to: conflictFromRef.current });
  }

  async function loadCurrent() {
    setReloading(true);
    const loaded = await reload();
    setReloading(false);
    setReloadFailed(loaded ? undefined : {});
  }

  /** The refused publish's own reason: a chosen group that cannot be used, else the problem's catalogue text. */
  const publishRefusalText = (error: unknown): string =>
    isApiError(error) && error.errors?.some((e) => e.code === 'GROUP_NOT_FOUND')
      ? t('access:add.groupGone')
      : problemText(error);

  /** PV-13, CH-043: the saved chapter's subchapter models by heading title and model name, for the restore warning. */
  const savedSubchapterModels = useMemo(() => {
    if (open !== 'history' || !chapter) return [];
    const titles = new Map(
      buildOutline((chapter.content ?? { blocks: [] }) as ChapterContent).subchapters.map((s) => [s.id, s.title]),
    );
    return (chapter.subchapterModels ?? []).map((s) => ({
      headingBlockId: s.headingBlockId,
      title: titles.get(s.headingBlockId) ?? '',
      model: savedNameOf(s.modelId),
    }));
  }, [open, chapter, savedNameOf]);

  /** CH-052: the saved chapter's main areas by row and area name, for the restore confirmation. */
  const savedMainAreas = useMemo(() => {
    if (open !== 'history' || !chapter) return [];
    const titles = new Map(
      buildOutline((chapter.content ?? { blocks: [] }) as ChapterContent).subchapters.map((s) => [s.id, s.title]),
    );
    const models = [...loadedModels, ...(savedOnly.data ?? [])];
    const { index, choices } = areaCatalog(models);
    return (chapter.mainAreas ?? []).map(({ headingBlockId, textureId, areaId }) => {
      const own = chapter.subchapterModels?.find((s) => s.headingBlockId === headingBlockId)?.modelId;
      const modelId = own ?? chapter.mainModelId!;
      const known = choices.find((c) => c.modelId === modelId && c.textureId === textureId && c.areaId === areaId);
      return {
        headingBlockId,
        row:
          headingBlockId === null
            ? t('editor.models.intro')
            : titles.get(headingBlockId) || t('editor.models.untitled'),
        area: known?.areaName ?? t('editor.mainArea.unknown'),
        // Not judged while the model is not read.
        lost: models.some((m) => m.id === modelId) && !areaExists(index, { modelId, textureId, areaId }),
        unchecked: !models.some((m) => m.id === modelId),
      };
    });
  }, [open, chapter, loadedModels, savedOnly.data, t]);

  /**
   * PV-12: the import was written into this chapter (a new version), however its dialog ended (DEVCR-PV-12 MINOR-1).
   * The editor reads the chapter again and starts from it (the page keys the form on the version); the local draft of
   * the old version is dropped (the dialog said unsaved changes go), other remotes are told.
   */
  function onImported(id: string) {
    localDraft.clear({ offered: true });
    void invalidate(id).then(() => {
      // A read that failed starts no editor: a later one, for another reason, must not take the request up.
      const key = editorQueryKey(getGetChapterQueryKey(id));
      if (openerRef && queryClient.getQueryState(key)?.error) openerRef.current = undefined;
    });
    events.emit('content:changed', { kind: 'chapter', id });
    // The page of a chapter this form has just created reads nothing by itself; after `reload` the notice of the new
    // editor takes the keyboard.
    if (stayed) void reload();
    else if (openerRef) openerRef.current = 'import';
  }

  /** "Kapitola se mezitím změnila", its differences folded. */
  async function openConflict(
    publish: typeof unsettled = null,
    unsent = false,
    keep = editing ? () => localDraft.keep() : undefined,
  ) {
    setMoved(unsent);
    // A new chapter's text is on the server; a stored one's is kept for the version the author may load next.
    setKept(keep !== undefined && (await keep()));
    setUnsettled(publish);
    setShowDiff(false);
    setOpen('conflict');
  }

  /** #559: a page not on screen must not show its old copy while it reads again. */
  const dropCopies = (id: string) => {
    if (id) queryClient.removeQueries({ queryKey: getGetChapterQueryKey(id), exact: true, type: 'inactive' });
    queryClient.removeQueries({ queryKey: getListChaptersQueryKey(), type: 'inactive' });
  };

  /** PV-13: a version was restored; the editor starts again from the returned chapter (a new version). */
  function onVersionRestored(next: Chapter, restoredVersion: number) {
    setOpen(null);
    localDraft.clear({ offered: true });
    let note: string | undefined;
    if (next.id) {
      const pageKey = getGetChapterQueryKey(next.id);
      // The answer of a write leaves `myRight` out: a copy on hand keeps its own, without one none is written.
      queryClient.setQueryData<Chapter>(pageKey, (old) => old && { ...next, myRight: old.myRight });
      // Only an open editor: written after it was left, the copy would stay and start the next editor without a read.
      // And only this one's: a copy read since belongs to another editor, which would start again and lose its text
      // (#584). The message tells its author instead.
      const editorKey = editorQueryKey(pageKey);
      const copy = queryClient.getQueryData<Chapter>(editorKey);
      if (guard.isOpen()) {
        if (openerRef) openerRef.current = 'history';
        // With its own `myRight`, or a co-author's restore would turn the editor into "not yours".
        if (queryClient.getQueryState(editorKey))
          queryClient.setQueryData<Chapter>(editorKey, { ...next, myRight: copy?.myRight });
      } else {
        const older = copy !== undefined && (copy.version ?? 1) < (next.version ?? 1);
        note = older ? t('editor.left.restoredOpen', { name: next.name ?? '' }) : (next.name ?? '');
      }
      queryClient.removeQueries({ queryKey: getListChaptersQueryKey(), type: 'inactive' });
      void queryClient.invalidateQueries({ queryKey: getListChaptersQueryKey() });
      events.emit('content:changed', { kind: 'chapter', id: next.id });
    }
    const title = t('editor.history.restored', { version: restoredVersion });
    showToast({ tone: 'success', title, ...(note ? { description: note } : null) });
  }

  const invalidate = (id: string, keep = false) => {
    dropCopies(id);
    return Promise.all([
      // #574: once this editor was left, the editor's copy (under the page's key) is another open form's: reading it
      // again would start that form again and drop what is typed there.
      queryClient.invalidateQueries({ queryKey: getGetChapterQueryKey(id), exact: keep || !guard.isOpen() }),
      queryClient.invalidateQueries({ queryKey: getListChaptersQueryKey() }),
    ]);
  };

  function finish(id: string, what: 'created' | 'saved' | 'published', keeps: boolean) {
    void invalidate(id);
    events.emit('content:changed', { kind: 'chapter', id });
    const toast = {
      created: t('editor.toast.created'),
      saved: t('editor.toast.saved'),
      published: t('editor.toast.published'),
    }[what];
    // #574: a save that ends after the editor was left names the chapter.
    const description = keeps ? t('editor.left.draft', { name: name.trim() }) : name.trim();
    showToast({ tone: 'success', title: toast, ...(guard.isOpen() ? null : { description }) });
    guard.release(hrefs.detail(basePath, id));
  }

  async function remove() {
    if (!chapter?.id) return;
    setSaving('delete');
    conflictFromRef.current = 'delete';
    let sent = false;
    try {
      const version = await writeVersion();
      sent = true;
      await deleteChapter(chapter.id, { version });
      dropCopies(chapter.id);
      void queryClient.invalidateQueries({ queryKey: getListChaptersQueryKey() });
      events.emit('content:changed', { kind: 'chapter', id: chapter.id });
      showToast({ tone: 'success', title: t('editor.toast.deleted', { name: chapter.name ?? '' }) });
      localDraft.clear({ offered: true });
      guard.release(hrefs.list(basePath));
    } catch (error) {
      setSaving(null);
      if (!guard.isOpen()) {
        const outcome = failureOutcome(error);
        const refused = isApiError(error) && error.status === 404 ? problemText(error) : t('editor.left.notDeleted');
        const title = !sent || outcome === 'refused' ? refused : t('editor.left.deleteUnknown');
        if (outcome) showToast({ tone: 'warning', title, description: chapter.name ?? '' });
      } else if (isApiError(error) && error.code === 'VERSION_CONFLICT') await openConflict(null, !sent);
      else {
        setOpen(null);
        setFailedDelete(sent && failureOutcome(error) === 'unanswered' ? 'unknown' : 'failed');
        setSaveError(error);
      }
    }
  }

  const blockedFindings = [...refused, ...errors];
  const saveCode = isApiError(saveError) ? saveError.code : '';
  const saveUnknown = saveCode === 'SAVE_UNKNOWN';
  const createProblem =
    saveCode === 'CREATE_UNKNOWN'
      ? t('editor.createUnknown.text')
      : saveCode === 'CREATE_STALE'
        ? t('editor.createStale.text')
        : undefined;
  const subchapterCount = rows.length;
  const cancel = () => guard.go(chapter?.id ? hrefs.detail(basePath, chapter.id) : hrefs.list(basePath));
  const previewLabel = mode === 'preview' ? t('editor.actions.backToEdit') : t('editor.actions.preview');
  const togglePreview = () => {
    if (mode === 'preview') setMode('edit');
    else void currentCheck().then(() => setMode('preview'));
  };
  const title = editing ? t('editor.title.edit') : t('editor.title.create');

  return (
    <Page
      title={title}
      actions={
        editing ? (
          <>
            <Button
              variant="quiet"
              data-opens="history"
              onPress={() => {
                conflictFromRef.current = 'history';
                setOpen('history');
              }}
            >
              {t('editor.actions.history')}
            </Button>
            {moodleImport ? (
              <Button variant="quiet" data-opens="import" onPress={() => setOpen('import')}>
                {t('import.open')}
              </Button>
            ) : null}
            {manages ? (
              <Button variant="quiet" data-opens="delete" onPress={() => (setSaveError(null), setOpen('delete'))}>
                {t('editor.actions.delete')}
              </Button>
            ) : null}
          </>
        ) : undefined
      }
    >
      <div className={styles.editor}>
        {takesLong ? (
          <Notification tone="warning" title={t('common:save.slow.title')}>
            <p>{t('common:save.slow.text')}</p>
          </Notification>
        ) : null}
        {reloadFailed ? (
          <div ref={reloadFailedRef} tabIndex={-1}>
            <Notification
              tone="danger"
              live="off"
              title={t('editor.reloadFailed.title')}
              action={
                <Button
                  variant="secondary"
                  isPending={reloading}
                  pendingLabel={t('editor.loading')}
                  onPress={() => void loadCurrent()}
                >
                  {t('common.retry')}
                </Button>
              }
            >
              {t('editor.reloadFailed.text')}
            </Notification>
          </div>
        ) : reloaded ? (
          <div ref={reloadedRef} tabIndex={-1}>
            <Notification tone="info" live="off" title={t('editor.reloaded.title')}>
              {t('editor.reloaded.text')}
            </Notification>
          </div>
        ) : null}

        {restored ? (
          <div ref={restoredRef} tabIndex={-1}>
            <Notification tone="info" live="off" title={t('editor.restored.title')}>
              {t('editor.restored.text')}
            </Notification>
          </div>
        ) : null}

        {localDraft.offer ? (
          <LocalDraftOffer
            // The next offer is a new notice: a second press meant for this one does not answer it.
            key={localDraft.offer.savedAt}
            title={t('editor.localDraft.title', { when: format.dateTime(new Date(localDraft.offer.savedAt)) })}
            warning={
              localDraft.offer.failed
                ? t('editor.localDraft.failed')
                : localDraft.offer.outdated
                  ? t('editor.localDraft.outdated')
                  : undefined
            }
            restoreLabel={t('editor.localDraft.restore')}
            discardLabel={t('editor.localDraft.discard')}
            onRestore={restoreLocalDraft}
            onDiscard={discardLocalDraft}
          />
        ) : null}

        {failure ? (
          <div ref={publishFailedRef} tabIndex={-1}>
            {/* Focused instead of announced: as an alert it would be read a second time. */}
            <Notification tone="warning" live="off" title={t('editor.publishFailed.title')}>
              {failure.problem ?? t('editor.publishFailed.text')}
            </Notification>
          </div>
        ) : null}

        {/* #638: a delete that failed after a refused save is said too; what refused the save still holds. */}
        {blocked && (blockedFindings.length > 0 || (saveError && !failedDelete)) ? (
          <div ref={blockedRef} tabIndex={-1} className={styles.blocked}>
            <Notification tone="danger" title={t('editor.blocked.title')}>
              {blockedFindings.length > 0
                ? blockedFindings.map((f) => sentence(f)).join(' ')
                : t('editor.blocked.text')}
            </Notification>
          </div>
        ) : null}
        {saveError && (!blocked || failedDelete) ? (
          <div ref={revealNotice}>
            <Notification
              tone="danger"
              title={
                failedDelete === 'unknown'
                  ? t('editor.left.deleteUnknown')
                  : failedDelete
                    ? t('editor.deleteFailed')
                    : saveUnknown || saveCode === 'CREATE_UNKNOWN'
                      ? t('editor.left.saveUnknown')
                      : t('editor.saveFailed')
              }
            >
              {failedDelete === 'unknown'
                ? t('editor.deleteUnknown.text')
                : createProblem
                  ? createProblem
                  : saveUnknown
                    ? isServerFault(saveError)
                      ? t('common:saveServerFault')
                      : t('editor.saveUnknown.text')
                    : isApiError(saveError) && saveError.code === 'NOT_SAVED'
                      ? t('editor.notSaved.text')
                      : tooLargeOnSave(saveError)
                        ? t('editor.findings.DOCUMENT_TOO_LARGE')
                        : editing && !failedDelete && forbiddenOnSave(saveError)
                          ? t('editor.saveForbidden')
                          : problemText(saveError)}
            </Notification>
          </div>
        ) : null}

        <CheckPanel
          title={t('editor.check.title')}
          subtitle={t('editor.check.subtitle')}
          items={items}
          summary={(counts) => t('editor.check.summary', counts)}
          severityLabels={{
            error: t('editor.check.severity.error'),
            warning: t('editor.check.severity.warning'),
            ok: t('editor.check.severity.ok'),
          }}
          hint={t('editor.check.hint')}
        />

        {mode === 'preview' ? (
          check.content ? (
            <LazySection
              name={t('editor.actions.preview')}
              fallback={<Skeleton label={t('editor.preview.loading')} rows={6} variant="text" />}
            >
              <StudentPreview
                name={name}
                description={description}
                content={check.content}
                mainModelId={mainModelId}
                subchapterModels={subModels}
                mainAreas={shownAreas}
                models={loadedModels}
              />
            </LazySection>
          ) : (
            <Notification tone="warning" title={t('editor.preview.invalid')} />
          )
        ) : null}

        {/* Hidden, not unmounted, during the preview: the editor keeps its state (undo history, caret). */}
        <div ref={sectionsRef} hidden={mode === 'preview'} className={styles.sections}>
          <section className={styles.panel} aria-labelledby={`${baseId}-basics`}>
            <h2 id={`${baseId}-basics`} className={styles.panelTitle}>
              {t('editor.basics.title')}
            </h2>
            <TextField
              label={t('editor.basics.name')}
              value={name}
              onChange={setName}
              isRequired
              maxLength={200}
              {...(findings.some((f) => f.code === 'CHAPTER_TITLE_EMPTY') && blocked
                ? { isInvalid: true, errorMessage: t('editor.findings.CHAPTER_TITLE_EMPTY') }
                : {})}
            />
            <TextField
              label={t('editor.basics.description')}
              description={t('editor.basics.descriptionHint')}
              value={description}
              onChange={setDescription}
              maxLength={2000}
            />
          </section>

          <section className={styles.panel} aria-labelledby={`${baseId}-content`}>
            <div className={styles.panelHead}>
              <h2 id={`${baseId}-content`} className={styles.panelTitle}>
                {t('editor.content.title')}
              </h2>
              <span className={styles.muted}>{t('editor.content.hint')}</span>
            </div>
            {editorFailed ? (
              <Notification tone="danger" title={t('editor.content.failed.title')}>
                {t('editor.content.failed.text')}
              </Notification>
            ) : (
              // Only the editor's own load is retried: a running one would start again from the stored content (#527).
              <LazySection
                name={t('editor.content.title')}
                holdsInput={() => editorRef.current !== null}
                fallback={<Skeleton label={t('editor.content.loading')} rows={6} variant="text" />}
              >
                {/* R58: the editor starts once the stored images are loaded (it reads its start once). */}
                {initialImages.ready ? (
                  <ContentEditor
                    ref={editorRef}
                    initial={initialContent}
                    imageUrls={initialImages.urls}
                    label={t('editor.content.label')}
                    onChange={onContentChange}
                    onPending={onContentPending}
                    onAreaLinkRequest={onAreaLinkRequest}
                    onError={onEditorError}
                  />
                ) : (
                  <Skeleton label={t('editor.content.loading')} rows={6} variant="text" />
                )}
              </LazySection>
            )}
          </section>

          <ModelsPanel
            id={`${baseId}-${MODELS_ANCHOR}`}
            rows={rows}
            mainModelId={mainModelId}
            subchapterModels={subModels}
            nameOf={nameOf}
            models={loadedModels}
            orphans={findings
              .filter((f) => f.code === 'SUBCHAPTER_MODEL_ORPHANED' || f.code === 'SUBCHAPTER_MAIN_AREA_ORPHANED')
              .map(sentence)}
            mainAreas={shownAreas}
            choices={catalog.choices}
            areasReady={areasReady}
            intro={buildOutline(lastGood).introBlockIds.length > 0 || Object.hasOwn(mainAreas, '')}
            dropped={droppedAreas.map(({ key, dropped }) => ({ key, row: rowName(key), area: dropped.name }))}
            undo={undoPlan()}
            onChooseArea={(key, row, modelId) => setAreaPick({ key, row, modelId })}
            onRemoveArea={(key) => changeArea(key, null)}
            loadError={models.isError ? problemText(models.error) : null}
            onPick={({ headingId, title: rowTitle, selectedId }) =>
              setPicker({ headingId, subchapterTitle: rowTitle, ...(selectedId ? { selectedId } : {}) })
            }
            onRemove={(headingId) => {
              const next = { ...subModels };
              delete next[headingId];
              changeModels(mainModelId, next);
            }}
          />
        </div>
        <SaveBar
          label={t('editor.actions.label')}
          status={
            <>
              {editing ? (
                <StatusBadge
                  tone={published ? 'success' : 'neutral'}
                  label={published ? t('list.state.published') : t('list.state.draft')}
                />
              ) : null}
              <span>{editing ? t('editor.status.editing') : t('editor.status.new')}</span>
              {dirty ? <span className={styles.muted}>· {t('editor.status.dirty')}</span> : null}
            </>
          }
          summary={t('editor.status.summary', { subchapters: subchapterCount, models: modelIds.length })}
          more={[
            {
              id: 'cancel',
              label: t('editor.actions.cancel'),
              onAction: cancel,
              control: (
                <Button variant="quiet" onPress={cancel}>
                  {t('editor.actions.cancel')}
                </Button>
              ),
            },
            {
              id: 'preview',
              label: previewLabel,
              onAction: togglePreview,
              control: (
                <Button
                  id={`${baseId}-preview-toggle`}
                  variant="secondary"
                  aria-pressed={mode === 'preview'}
                  onPress={togglePreview}
                >
                  {previewLabel}
                </Button>
              ),
            },
          ]}
        >
          {published ? null : (
            <Button
              variant="secondary"
              data-opens="draft"
              isPending={saving === 'draft'}
              pendingLabel={t('editor.actions.saving')}
              isDisabled={saving !== null}
              onPress={() => void requestSave('draft')}
            >
              {t('editor.actions.saveDraft')}
            </Button>
          )}
          {published || manages ? (
            <Button
              data-opens="main"
              isPending={saving === 'publish'}
              pendingLabel={t('editor.actions.saving')}
              isDisabled={saving !== null}
              onPress={() => void requestSave('publish')}
            >
              {published ? t('editor.actions.savePublished') : t('editor.actions.publish')}
            </Button>
          ) : null}
        </SaveBar>
      </div>

      <ModelPicker
        target={picker}
        onClose={() => setPicker(null)}
        onSelect={(model) => {
          setPickedNames((names) => ({ ...names, [model.id]: model.name }));
          if (picker?.headingId) changeModels(mainModelId, { ...subModels, [picker.headingId]: model.id });
          else changeModels(model.id, subModels);
          setPicker(null);
        }}
      />

      <AreaLinkDialog
        request={areaRequest}
        choices={catalog.choices}
        onClose={() => setAreaRequest(undefined)}
        onConfirm={(area) => editorRef.current?.insertAreaLink(area)}
      />

      {areaPick ? (
        <AreaLinkDialog
          request={{
            current: areaAt(shownAreas, areaPick.key)
              ? { modelId: areaPick.modelId, ...areaAt(shownAreas, areaPick.key)! }
              : null,
          }}
          choices={catalog.choices.filter((c) => c.modelId === areaPick.modelId)}
          oneModel={{
            title: t('editor.mainArea.title', { row: areaPick.row }),
            confirm: t('editor.mainArea.confirm'),
          }}
          onClose={() => setAreaPick(undefined)}
          onConfirm={(area) => changeArea(areaPick.key, area)}
        />
      ) : null}

      <LazyDialog
        isOpen={open === 'publish'}
        onOpenChange={(isOpen) => !isOpen && setOpen(null)}
        // A draft's dialog is a form (who reads it); a published chapter's only asks about the warnings.
        role={published ? 'alertdialog' : 'dialog'}
        // Warnings are heard on opening also above the form of a draft, which stays out of the description.
        described={published || warnings.length > 0}
        title={warnings.length > 0 ? t('editor.publishDialog.title') : t('editor.publishDialog.titlePlain')}
        closeLabel={t('editor.publishDialog.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('editor.publishDialog.back')}
            </Button>
            <Button
              isDisabled={!published && choiceBlocked}
              onPress={() => {
                if (!check.content) return;
                // A draft goes out with who reads it (#248); a published chapter keeps its grants.
                const chosen = published ? null : publishAccess(choice);
                if (chosen && !chosen.ok) setChoiceProblem(chosen.problem);
                else void save('publish', check.content, chosen?.access);
              }}
            >
              {warnings.length > 0 ? t('editor.publishDialog.confirm') : t('editor.publishDialog.confirmPlain')}
            </Button>
          </>
        )}
      >
        {/* The count is said even where the list is too long to be read with it (#681). */}
        {warnings.length > 0 ? <p>{t('editor.publishDialog.warnings', { count: warnings.length })}</p> : null}
        {warnings.length > 0 ? (
          <ul className={styles.dialogList}>
            {warnings.map((f) => (
              <li key={`${f.code}-${f.blockId ?? ''}-${JSON.stringify(f.params ?? {})}`}>{sentence(f)}</li>
            ))}
          </ul>
        ) : null}
        <p>{t('editor.publishDialog.published')}</p>
        {published ? null : (
          <LazySection fallback={<Skeleton label={t('editor.publishDialog.titlePlain')} rows={3} />}>
            {refusal ? (
              <p role="alert" className={styles.refusal}>
                {refusal}
              </p>
            ) : null}
            <PublishAccess
              chapterId={chapter?.id}
              value={choice}
              onChange={(next) => {
                setChoice(next);
                setChoiceProblem(null);
                setRefusal(null);
              }}
              problem={choiceProblem}
              onBlockedChange={setChoiceBlocked}
            />
          </LazySection>
        )}
      </LazyDialog>

      <LazyDialog
        isOpen={open === 'conflict'}
        onOpenChange={(isOpen) => !isOpen && closeConflict()}
        role="alertdialog"
        title={unsettled?.unknown ? t('editor.publishUnknown.title') : t('editor.conflict.title')}
        closeLabel={t('editor.conflict.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('editor.conflict.back')}
            </Button>
            <Button
              onPress={() => {
                closeConflict();
                void loadCurrent();
              }}
            >
              {t('editor.conflict.reload')}
            </Button>
          </>
        )}
      >
        {unsettled ? (
          <p>{unsettled.unknown ? t('editor.publishUnknown.text') : t('editor.publishConflict.text')}</p>
        ) : (
          <>
            <p>{moved ? t('editor.conflict.movedText') : t('editor.conflict.text')}</p>
            {kept || dirty ? <p>{kept ? t('editor.conflict.reloadNote') : t('editor.conflict.lostNote')}</p> : null}
          </>
        )}
        {chapter?.id ? (
          <div>
            <Button variant="secondary" aria-expanded={showDiff} onPress={() => setShowDiff((shown) => !shown)}>
              {showDiff ? t('editor.conflict.hideDiff') : t('editor.conflict.showDiff')}
            </Button>
          </div>
        ) : null}
        {showDiff && chapter?.id ? (
          <LazySection fallback={<Skeleton label={t('editor.conflict.diff.loading')} rows={3} variant="text" />}>
            <ConflictDiff chapterId={chapter.id} mine={raw} />
          </LazySection>
        ) : null}
      </LazyDialog>

      {chapter?.id ? (
        <LazyDialog
          isOpen={open === 'history'}
          onOpenChange={(isOpen) => !isOpen && setOpen(null)}
          title={t('editor.history.title')}
          closeLabel={t('editor.history.close')}
        >
          <LazySection fallback={<Skeleton label={t('editor.history.loading')} rows={4} />}>
            <History
              chapterId={chapter.id}
              version={chapter.version ?? 1}
              state={chapter.state}
              lostRef={restoreRef}
              chapterName={chapter.name ?? ''}
              dirty={dirty}
              onRestored={onVersionRestored}
              onConflict={openConflict}
              subchapterModels={savedSubchapterModels}
              mainAreas={savedMainAreas}
            />
          </LazySection>
        </LazyDialog>
      ) : null}

      {open === 'import' && chapter?.id ? (
        <LazySection onClose={() => setOpen(null)} fallback={null}>
          <MoodleImportDialog
            target={{ chapterId: chapter.id, version: chapter.version ?? 1, name: chapter.name ?? '', dirty }}
            onClose={() => setOpen(null)}
            onImported={onImported}
            onOpenEditor={(id) => {
              setOpen(null);
              onImported(id);
            }}
          />
        </LazySection>
      ) : null}

      <LazyDialog
        isOpen={open === 'delete'}
        onOpenChange={(isOpen) => !isOpen && setOpen(null)}
        role="alertdialog"
        title={t('editor.deleteDialog.title')}
        closeLabel={t('editor.deleteDialog.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('editor.deleteDialog.cancel')}
            </Button>
            <Button
              isPending={saving === 'delete'}
              pendingLabel={t('editor.actions.saving')}
              onPress={() => void remove()}
            >
              {t('editor.deleteDialog.confirm')}
            </Button>
          </>
        )}
      >
        <p>{t('editor.deleteDialog.text', { name: chapter?.name ?? '' })}</p>
        <p>{t('editor.deleteDialog.models')}</p>
        <LinkedQuizzes page={linkedQuizzes.data} failed={linkedQuizzes.isError} />
        <p>{t('editor.deleteDialog.history')}</p>
      </LazyDialog>

      <LeaveGuardDialog
        isOpen={guard.pending !== null}
        title={t('editor.leave.title')}
        text={published ? t('editor.leave.textPublished') : t('editor.leave.text')}
        closeLabel={t('editor.leave.close')}
        stayLabel={t('editor.leave.stay')}
        leaveLabel={t('editor.leave.leave')}
        saveLabel={published ? t('editor.leave.savePublished') : t('editor.leave.saveDraft')}
        onStay={guard.stay}
        {...(sending
          ? {
              title: t('common:save.leave.title'),
              text: t('common:save.leave.text'),
              leaveLabel: t('common:save.leave.leave'),
              saveLabel: undefined,
            }
          : {})}
        // An explicit "Odejít bez uložení" is a deliberate discard: the local record goes too (a closed tab keeps it).
        onLeave={() => {
          // #715: left during a save, the text is not discarded: the save may still fail.
          if (!sending) localDraft.clear();
          guard.leave();
        }}
        onSave={() => void guard.saveThenLeave(() => requestSave('draft'))}
      />
    </Page>
  );
}

/**
 * CH-009 in the delete dialog (PV-13): the quizzes linked to the chapter by name ("odpojí se, zůstanou"); nothing while
 * they load or when there are none; a failed list still says what happens to them.
 */
function LinkedQuizzes({ page, failed }: { page: QuickQuizPage | undefined; failed: boolean }) {
  const { t } = useTranslation('chapters');
  if (failed) return <p>{t('editor.deleteDialog.quizzesUnknown')}</p>;
  const elements = page?.elements ?? [];
  const total = page?.total ?? 0;
  if (elements.length === 0) return null;
  return (
    <>
      <p>{t('editor.deleteDialog.quizzes', { count: total })}</p>
      <ul className={styles.dialogList}>
        {elements.map((quiz) => (
          <li key={quiz.id}>{quiz.name}</li>
        ))}
        {total > elements.length ? (
          <li>{t('editor.deleteDialog.quizzesMore', { count: total - elements.length })}</li>
        ) : null}
      </ul>
    </>
  );
}
