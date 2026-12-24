import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import {
  createdItem,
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
import { useListChapters } from '@mish/api-client/chapters';
import {
  createQuiz,
  getGetQuizQueryKey,
  getGetQuizSummaryQueryKey,
  getGetQuizWithAnswersQueryKey,
  getListQuizzesQueryKey,
  getQuizWithAnswers,
  publishQuiz,
  updateQuiz,
  type QuizInput,
  type QuizWithAnswers,
} from '@mish/api-client/quizzes';
import { useFormat, useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { QUESTION_TYPES, QUIZ_LIMITS, type QuestionType } from '@mish/quiz-core';
import { Button } from '@mish/ui/button';
import { CheckPanel, type CheckItem } from '@mish/ui/check-panel';
import { LeaveGuardDialog, useLeaveGuard } from '@mish/ui/leave-guard';
import { revealNotice, SaveBar } from '@mish/ui/save-bar';
import { LocalDraftOffer, useLocalDraft } from '@mish/ui/local-draft';
import { Notification, LazyDialog, useFailureFocus } from '@mish/ui/notification';
import { StatusBadge } from '@mish/ui/status-badge';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { showToast } from '@mish/ui/toast';
import { hrefs } from '../routes';
import { BasicsPanel } from './BasicsPanel';
import type { ChapterChoice } from './ChapterField';
import { blocking, checkDraft, focusCandidates, questionOf, serverFindings, type EditorFinding } from './check';
import {
  createQuestion,
  duplicate,
  emptyDraft,
  fromQuiz,
  move,
  sameQuiz,
  toInput,
  totalPoints,
  without,
  withStoredIds,
  type Draft,
  type DraftQuestion,
} from './draft';
import { Field, focusField, NativeSelect } from './fields';
import { findingText, typeLabel } from './findingText';
import { ModelDialog } from './ModelDialog';
import { useProblemText } from '../common/problem';
import { useChapterGone, useChapterNames } from '../common/useChapterNames';
import { useViewer } from '../common/viewer';
import { FIELD_POINTER, QuestionCard } from './QuestionCard';
import { modelStatuses, useModels } from './useModels';
import styles from './Editor.module.css';

type Intent = 'save' | 'publish';
/** The button of the action bar that started a save: "Uložit jako koncept", or the main one (publish, save changes). */
type SaveButton = 'draft' | 'main';
export type ReloadResult = { loaded: true } | { loaded: false; error: unknown };
/**
 * Why the current version could not be read: refused for good (the quiz is gone, or no longer the viewer's to edit),
 * where "Zkusit znovu" cannot help, or anything else (network, 5xx), which a retry may get past.
 */
type ReloadFailure = { reason: 'gone' | 'forbidden' | 'other' };
const failureReason = (error: unknown): ReloadFailure['reason'] => {
  const status = isApiError(error) ? error.status : 0;
  if (status === 404 || status === 410) return 'gone';
  return status === 403 ? 'forbidden' : 'other';
};

/** Most 3D scenes alive at once: each is a WebGL context, and a browser gives a page only a handful. */
const MAX_SCENES = 2;
const ADD_ANCHOR = 'add-question';

export interface QuizEditorProps {
  Page: ComponentType<RemotePageProps>;
  /** The quiz to edit (with its key, as `getQuizWithAnswers` returns it); absent on /quizzes/new. */
  quiz?: QuizWithAnswers;
  /** Where the quiz list and the quiz pages are mounted. */
  basePath: string;
  /** A new quiz was saved and the editor stays: the page then keeps it under the quiz's edit address. */
  onCreated: (id: string) => void;
  /**
   * Reads the quiz again (after "Kvíz se mezitím změnil"); the page then starts from the new version. Resolves whether
   * the read succeeded, and why not: after a failure the editor stays as it is and says so (#438).
   */
  reload: () => Promise<ReloadResult>;
  /** Started from the version that `reload` read: "Načtena aktuální verze" says so and takes the focus (#432). */
  reloaded?: boolean;
}

type Focus = { kind: 'field'; candidates: readonly string[] } | { kind: 'move'; to: number; direction: 'up' | 'down' };

/**
 * The quiz editor (#90, board KvizEditor): basics, the six question types, Kontrola from quiz-core, saving as a draft or
 * publishing, version conflicts (QZ-033) and leaving with unsaved changes. The rules are quiz-core's (`check.ts`); the
 * server stays the authority and its findings land at the same fields (`serverFindings`). The key is the author's:
 * this page is reachable only by the owner or an admin and the key goes nowhere else.
 */
export function QuizEditor(props: QuizEditorProps) {
  // "Obnovit" starts the form again from the stored draft (R57).
  const [restored, setRestored] = useState<{ body: Draft; n: number } | null>(null);
  // What the server holds after a save that left the editor open (with later changes unsaved).
  const [saved, setSaved] = useState<QuizWithAnswers>();
  // All outlive "Obnovit": the version saved for a publish whose result is unknown, a save and a create without an
  // answer.
  const createRef = useRef<OpenCreate<QuizInput>>(undefined);
  const unknownRef = useRef<number>(undefined);
  const lostRef = useRef<LostSave<QuizWithAnswers>>(undefined);
  const quiz = saved ?? props.quiz;
  return (
    <QuizEditorForm
      key={restored?.n ?? 0}
      {...props}
      {...(quiz ? { quiz } : null)}
      stayed={saved !== undefined}
      onStay={setSaved}
      unknownRef={unknownRef}
      lostRef={lostRef}
      createRef={createRef}
      // A form restored from the local draft holds the author's edits, not just the version that was loaded.
      reloaded={props.reloaded === true && !restored}
      restored={restored?.body}
      onRestore={(body) => setRestored({ body, n: (restored?.n ?? 0) + 1 })}
    />
  );
}

interface FormProps extends QuizEditorProps {
  restored: Draft | undefined;
  onRestore: (body: Draft) => void;
  stayed: boolean;
  onStay: (saved: QuizWithAnswers) => void;
  unknownRef: RefObject<number | undefined>;
  lostRef: RefObject<LostSave<QuizWithAnswers> | undefined>;
  createRef: RefObject<OpenCreate<QuizInput> | undefined>;
}

function QuizEditorForm({
  Page,
  quiz,
  basePath,
  onCreated,
  reload,
  reloaded,
  restored,
  onRestore,
  stayed,
  onStay,
  unknownRef,
  lostRef,
  createRef,
}: FormProps) {
  const { t } = useTranslation('quiz-editor');
  const navigate = useNavigate();
  const format = useFormat();
  const viewer = useViewer();
  const problemText = useProblemText('quiz-editor');
  const queryClient = useQueryClient();
  const baseId = useId();
  const editing = quiz !== undefined;
  const published = quiz?.state === 'published';

  const [initial, setInitial] = useState<Draft>(() => (quiz ? fromQuiz(quiz) : emptyDraft()));
  const initialJson = useMemo(() => JSON.stringify(initial), [initial]);
  const [draft, setDraft] = useState<Draft>(restored ?? initial);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => {
    if (!quiz || restored) return new Set((restored ?? initial).questions.map((q) => q.uid));
    return new Set();
  });
  const [scenes, setScenes] = useState<readonly string[]>([]);
  const [pickedNames, setPickedNames] = useState<Readonly<Record<string, string>>>({});
  const [picking, setPicking] = useState<string | null>(null);
  const [newType, setNewType] = useState<QuestionType>('SINGLE_CHOICE');
  // The conflict dialog is open, for the save of this button; "Zůstat v editoru" gives the focus back to it (#438).
  const [conflict, setConflict] = useState<SaveButton | null>(null);
  // The dialog is about a publish of the saved quiz `id`: someone else changed it since, or its result is unknown.
  const [unsettled, setUnsettled] = useState<{ id: string; unknown: boolean } | null>(null);
  // The conflict dialog may promise the unsaved text: it is stored.
  const [kept, setKept] = useState(false);
  // Nothing was sent: after an unknown publish the quiz turned out to be published or changed.
  const [moved, setMoved] = useState(false);
  // The latest press of a save button: an earlier one still reading the models is dropped.
  const pressRef = useRef(0);
  // The models are read again before a publish; the form stays editable and guarded meanwhile.
  const [reading, setReading] = useState<Intent | null>(null);
  // A new object for each return, so returning to the same button twice focuses it twice.
  const [returnFocus, setReturnFocus] = useState<{ to: SaveButton } | null>(null);
  // The last failed read of "Načíst aktuální verzi" (#438): a new object for each failure, so each one gives its notice
  // the focus; null: none failed.
  const [reloadFailed, setReloadFailed] = useState<ReloadFailure | null>(null);
  const [reloading, setReloading] = useState(false);
  const [saving, setSaving] = useState<Intent | null>(null);
  const [blocked, setBlocked] = useState<Intent | null>(null);
  const [refused, setRefused] = useState<readonly EditorFinding[]>([]);
  const [saveError, setSaveError] = useState<unknown>(null);
  // The quiz is saved and publishing it failed or was refused.
  const [publishFailed, setPublishFailed] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [focus, setFocus] = useState<Focus | null>(null);
  // Counts the refusals that still owe the alert the focus (a state, so it is served after the render that mounts it).
  const [alertFocus, setAlertFocus] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const blockedRef = useRef<HTMLDivElement>(null);
  const publishFailedRef = useRef<HTMLDivElement>(null);
  const reloadedRef = useRef<HTMLDivElement>(null);
  const restoredRef = useRef<HTMLDivElement>(null);
  const reloadFailedRef = useRef<HTMLDivElement>(null);

  // ---- the data the check needs: the models of the texture questions and the chapters ----
  const modelIds = useMemo(
    () => [...new Set(draft.questions.flatMap((q) => (q.type === 'TEXTURE_CLICK' && q.modelId ? [q.modelId] : [])))],
    [draft.questions],
  );
  const models = useModels(modelIds);
  const chapterList = useListChapters({ size: 100, sortBy: 'name', sortDir: 'asc' });
  // The chapter chosen here: the choice searches all of them, this list holds only the first.
  const [pickedChapter, setPickedChapter] = useState<ChapterChoice | null>(null);
  const linkedName =
    chapterList.data?.elements.find((c) => c.id === draft.chapterId)?.name ??
    (pickedChapter?.id === draft.chapterId ? pickedChapter?.name : undefined) ??
    (quiz?.chapterId === draft.chapterId ? quiz?.chapterName : undefined);
  // Neither (a restored local draft of a chapter past the list): read by its id; one that cannot be read shows by it.
  const otherName = useChapterNames(draft.chapterId && !linkedName && !chapterList.isPending ? [draft.chapterId] : []);
  // #724: a restored draft may hold a chapter that was deleted since.
  const chapterGone = useChapterGone(linkedName || draft.chapterId === quiz?.chapterId ? null : draft.chapterId);
  const chapterMayExist =
    draft.chapterId === null ||
    // The quiz's own chapter and one just chosen stand, whether the list shows them or not.
    draft.chapterId === quiz?.chapterId ||
    draft.chapterId === pickedChapter?.id ||
    chapterList.data?.elements.some((c) => c.id === draft.chapterId) ||
    // Not judged while the list is loading, failed, or may not show everything.
    !chapterList.isSuccess ||
    chapterList.data.total > chapterList.data.elements.length;
  const chapterExists = !chapterGone && chapterMayExist;

  const statusKey = [...models]
    .map(([id, m]) => `${id}:${m.status}:${m.model?.version ?? ''}:${m.model?.state ?? ''}`)
    .join('|');
  const check = useMemo(
    () => checkDraft({ draft, models: modelStatuses(models), chapterExists }),
    // `models` is rebuilt on every render; `statusKey` says when what the check reads of it has changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps, @eslint-react/exhaustive-deps
    [draft, statusKey, chapterExists],
  );

  // ---- what the form shows ----
  const findings = useMemo<EditorFinding[]>(() => [...refused, ...check.findings], [refused, check.findings]);
  const errorsNow = findings.filter((f) => f.blocks === 'save' || published);
  const warningsNow = findings.filter((f) => !(f.blocks === 'save' || published));
  const badQuestions = useMemo(() => new Set(findings.flatMap((f) => questionOf(f.pointer) ?? [])), [findings]);
  const shown = useMemo(() => (blocked ? findings : []), [blocked, findings]);
  const messages = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of shown) if (!map.has(f.pointer)) map.set(f.pointer, findingText(t, f));
    return map;
  }, [shown, t]);
  const cardFindings = (index: number) =>
    shown.filter((f) => questionOf(f.pointer) === index && !FIELD_POINTER.test(f.pointer));
  const sentence = (f: EditorFinding) =>
    f.blocks === 'publish' && !published ? t('check.publishOnly', { text: findingText(t, f) }) : findingText(t, f);

  const draftRef = useRef(draft);
  useEffect(() => {
    draftRef.current = draft;
  });
  const busy = saving ?? reading;

  const changed = JSON.stringify(draft) !== initialJson;
  const dirty = saving === null && changed;
  // #715: a save on its way is unsaved work until the server has answered.
  const sending = saving !== null;
  const guard = useLeaveGuard(dirty, navigate, sending, conflict !== null);
  const takesLong = useTakesLong(sending);
  // The local draft (R57, NAV-007): written every five seconds while there are unsaved changes, offered on the next start.
  const localDraft = useLocalDraft<Draft>({
    sub: viewer.user?.id,
    kind: 'quiz',
    id: quiz?.id,
    server: quiz ? { version: quiz.version ?? 1, updated: quiz.updated ? Date.parse(quiz.updated) : null } : undefined,
    start: initial,
    current: draft,
    // Kept while the save runs: the author may leave, and the save may fail (#584).
    dirty: changed,
    offerEnabled: restored === undefined && !stayed,
    equals: (a, b) => sameQuiz(toInput(a), toInput(b)),
    openCreate: createRef,
    onRestore,
  });
  const base = basePath;

  // ---- editing ----
  const update = useCallback((fn: (d: Draft) => Draft) => {
    setDraft(fn);
    setRefused([]);
  }, []);
  const patch = (changes: Partial<Draft>) => update((d) => ({ ...d, ...changes }));
  const setQuestion = (uid: string, question: DraftQuestion) =>
    update((d) => ({ ...d, questions: d.questions.map((q) => (q.uid === uid ? question : q)) }));
  const toggle = (uid: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(uid)) next.add(uid);
      return next;
    });

  function addQuestion(type: QuestionType) {
    const question = createQuestion(type);
    const n = draft.questions.length + 1;
    update((d) => ({ ...d, questions: [...d.questions, question] }));
    setExpanded((current) => new Set(current).add(question.uid));
    setAnnouncement(t('announce.added', { n }));
    setFocus({ kind: 'field', candidates: [`/questions/${n - 1}`] });
  }
  function removeQuestion(index: number) {
    const left = draft.questions.length - 1;
    update((d) => ({ ...d, questions: without(d.questions, index) }));
    setAnnouncement(t('announce.removed', { n: index + 1 }));
    setFocus({
      kind: 'field',
      candidates: left > 0 ? [`/questions/${Math.min(index, left - 1)}`, ADD_ANCHOR] : [ADD_ANCHOR],
    });
  }
  function duplicateQuestion(index: number) {
    const copy = duplicate(draft.questions[index]!);
    update((d) => ({ ...d, questions: [...d.questions.slice(0, index + 1), copy, ...d.questions.slice(index + 1)] }));
    setExpanded((current) => new Set(current).add(copy.uid));
    setAnnouncement(t('announce.duplicated', { n: index + 2 }));
    setFocus({ kind: 'field', candidates: [`/questions/${index + 1}`] });
  }
  function moveQuestion(from: number, to: number) {
    update((d) => ({ ...d, questions: move(d.questions, from, to) }));
    setAnnouncement(t('announce.moved', { n: to + 1, total: draft.questions.length }));
    setFocus({ kind: 'move', to, direction: to < from ? 'up' : 'down' });
  }
  const toggleScene = (uid: string) =>
    setScenes((current) =>
      current.includes(uid) ? current.filter((id) => id !== uid) : [...current, uid].slice(-MAX_SCENES),
    );

  /** Takes the keyboard to the field of a finding, opening its question first. */
  function showFinding(pointer: string) {
    const index = questionOf(pointer);
    const uid = index === null ? undefined : draft.questions[index]?.uid;
    if (uid) setExpanded((current) => new Set(current).add(uid));
    setFocus({ kind: 'field', candidates: [...focusCandidates(pointer), ADD_ANCHOR] });
  }

  // Focus after the render that made the target exist (an opened card, a new row, a moved button).
  useEffect(() => {
    if (!focus || !rootRef.current) return;
    setFocus(null);
    if (focus.kind === 'field') {
      focusField(rootRef.current, focus.candidates);
      return;
    }
    const section = rootRef.current.querySelector(`[data-field="/questions/${focus.to}"]`)?.closest('section');
    const wanted = section?.querySelector<HTMLButtonElement>(`[data-card-move="${focus.direction}"]`);
    const other = section?.querySelector<HTMLButtonElement>(
      `[data-card-move="${focus.direction === 'up' ? 'down' : 'up'}"]`,
    );
    (wanted && !wanted.disabled ? wanted : other)?.focus();
  }, [focus]);

  // #385: after a refused publish the button that had the focus was disabled: the notice saying what is left takes it
  // instead of <body>.
  useEffect(() => {
    if (publishFailed) publishFailedRef.current?.focus();
  }, [publishFailed]);

  // #432: "Načíst aktuální verzi" restarts the editor; the notice that the current version is loaded takes the focus
  // the dialog's button had.
  useEffect(() => {
    if (reloaded) reloadedRef.current?.focus();
  }, [reloaded]);

  // #438: "Obnovit" restarts the form from the local draft (QuizEditor keys it by the restore), so its button is gone
  // too; the notice that the unsaved edits are back takes the focus. Declared after the effects above, so it is the
  // last to focus when a restored form would also show the notice of a failed publish.
  useEffect(() => {
    if (restored) restoredRef.current?.focus();
  }, [restored]);

  // #438: a failed read of the current version leaves the form as it is; its notice takes the focus (again after each
  // failed "Zkusit znovu", whose button keeps the focus while pending).
  useEffect(() => {
    if (reloadFailed) reloadFailedRef.current?.focus();
  }, [reloadFailed]);

  // #438: the conflict dialog opens after the save, while its button was disabled (a browser moves the focus of a
  // disabled button to <body>), so the dialog has nothing to give the focus back to: the button is focused here.
  useEffect(() => {
    if (returnFocus) rootRef.current?.querySelector<HTMLElement>(`[data-save-button="${returnFocus.to}"]`)?.focus();
  }, [returnFocus]);

  // #638: after a save that failed, back to the pressed button.
  const pressedButtonRef = useRef<'draft' | 'main'>('main');
  useFailureFocus(
    saveError,
    () => rootRef.current?.querySelector<HTMLElement>(`[data-save-button="${pressedButtonRef.current}"]`),
    guard.pending !== null,
  );

  async function loadCurrent() {
    setReloading(true);
    const result = await reload();
    // A loaded new version starts another editor; this one only says when nothing was loaded.
    setReloading(false);
    setReloadFailed(result.loaded ? null : { reason: failureReason(result.error) });
  }

  // The alert exists only after the render that follows a refusal, so the focus waits for that commit, not for a frame.
  useEffect(() => {
    if (alertFocus > 0) blockedRef.current?.focus();
  }, [alertFocus]);

  // ---- saving ----
  // The author's copy (with the key) is dropped, not refetched: the next editor reads it afresh.
  const invalidate = (id: string, keep = false) => {
    // #574: once this editor was left, a copy in use is another open editor's: it stays, or that form starts again.
    const type = guard.isOpen() && !keep ? 'all' : 'inactive';
    queryClient.removeQueries({ queryKey: getGetQuizWithAnswersQueryKey(id), type });
    // #559: reset, not invalidated: the detail and the listing show their loading state, never the old copy.
    return Promise.all([
      queryClient.resetQueries({ queryKey: getGetQuizQueryKey(id) }),
      queryClient.resetQueries({ queryKey: getGetQuizSummaryQueryKey(id) }),
      queryClient.resetQueries({ queryKey: getListQuizzesQueryKey() }),
    ]);
  };

  // The cards at fault open, so the fields that show their own message are on screen.
  function open(found: readonly EditorFinding[]) {
    const uids = found.flatMap((f) => {
      const index = questionOf(f.pointer);
      return index === null || !draft.questions[index] ? [] : [draft.questions[index].uid];
    });
    if (uids.length > 0) setExpanded((current) => new Set([...current, ...uids]));
  }

  function refuse(intent: Intent, found: readonly EditorFinding[]) {
    setBlocked(intent);
    open(found);
    // The alert takes the focus, so a keyboard and screen-reader user lands on what to fix.
    setAlertFocus((n) => n + 1);
  }

  async function requestSave(intent: Intent) {
    setSaveError(null);
    setRefused([]);
    const press = ++pressRef.current;
    let { body, findings: found } = check;
    let blockers = blocking(found, intent, published);
    if (blockers.some((f) => f.code === 'MODEL_NOT_PUBLISHED')) {
      // #580: the model may have been published elsewhere since it was read.
      setReading(intent);
      const now = new Map(models);
      await Promise.all(
        [...models].map(async ([id, m]) => {
          const model = (await m.refetch?.())?.data;
          if (model) now.set(id, { status: 'ready', model });
        }),
      );
      setReading(null);
      if (!guard.isOpen() || press !== pressRef.current) return;
      // What is in the form now, typed during the read too.
      ({ body, findings: found } = checkDraft({ draft: draftRef.current, models: modelStatuses(now), chapterExists }));
      blockers = blocking(found, intent, published);
    }
    if (blockers.length > 0) return refuse(intent, blockers);
    await save(intent, body);
  }

  /**
   * The editor stays open: the saved version is the stored state, what was typed since `from` was sent is unsaved. A new
   * quiz takes the address of its edit page.
   */
  function stay(saved: QuizWithAnswers, body: QuizInput, from: Draft) {
    void invalidate(saved.id!, true);
    setInitial(withStoredIds(from, body, saved));
    setDraft((d) => withStoredIds(d, body, saved));
    goOn(saved);
    setSaving(null);
  }

  /** The form goes on over the stored quiz; a new one takes the address of its edit page. */
  function goOn(saved: QuizWithAnswers) {
    onStay(saved);
    if (editing) return;
    onCreated(saved.id!);
    guard.replace(hrefs.edit(base, saved.id!), SAME_PAGE_STATE);
  }

  /** The quiz is saved; publishing met someone else's change, or its result could not be read. */
  async function publishUnsettled(id: string, version: number, unknown: boolean, name: string) {
    void invalidate(id, true);
    setSaving(null);
    if (unknown) unknownRef.current = version;
    if (!guard.isOpen()) {
      // Unknown also when the quiz was deleted meanwhile, so nothing says it is saved.
      const title = unknown ? t('publishUnknown.title') : t('publishConflict.title');
      return showToast({ tone: 'warning', title, description: name });
    }
    // A new quiz's text is on the server; a stored one's is kept for the version the author may load next.
    if (editing) setKept(await localDraft.keep());
    setUnsettled({ id, unknown });
    setConflict('main');
  }

  function closeConflict() {
    if (conflict) setReturnFocus({ to: conflict });
    setConflict(null);
    setUnsettled(null);
  }

  async function save(intent: Intent, body: typeof check.body) {
    const button = intent === 'save' && !published ? 'draft' : 'main';
    pressedButtonRef.current = button;
    setSaving(intent);
    // A new save: what is said about an earlier publish no longer holds.
    setPublishFailed(false);
    // Whatever the save ends with (stored, a conflict, no answer), the other pages' copies are old.
    if (quiz) void invalidate(quiz.id!, true);
    const from = draftRef.current;
    const typed = () => JSON.stringify(draftRef.current) !== JSON.stringify(from);
    /**
     * For an editor that goes: stores what was typed while saving as unsaved work of the saved quiz, so that the quiz
     * offers it on its next opening. Without typing, or when that does not work, the local record goes.
     */
    const keepTyped = async (saved: QuizWithAnswers) => {
      const version = saved.version!;
      const text = withStoredIds(draftRef.current, body, saved);
      const kept = typed() && (await localDraft.keep({ id: saved.id!, version, body: text }));
      if (!kept) localDraft.clear();
      return kept;
    };
    // #715: the text is in the browser before the request leaves it.
    localDraft.writeNow(from);
    let stored: QuizWithAnswers | undefined;
    // What the text is stored over; a new quiz has none until its create is known.
    let target = quiz;
    // The quiz an earlier create without an answer turned out to have made, with older text (#646).
    let found: QuizWithAnswers | undefined;
    const keepText = () => localDraft.keep(found && { id: found.id!, version: found.version! });
    // False while only the read before the write runs.
    let sent = !editing;
    try {
      // The answer carries the ids the server assigned (R41, QZ-037): the editor starts from it, never from its own ids.
      if (!target) {
        const first = await sendCreate(
          (input, key) => {
            // The local draft takes the open create along: a reload, or a new form, repeats it instead of creating.
            void localDraft.keep();
            return createQuiz(input, { headers: { 'Idempotency-Key': key } });
          },
          body,
          createRef,
          getQuizWithAnswers,
        );
        if (first.repeated) await createdItem(createRef, () => getQuizWithAnswers(first.created.id!));
        createRef.current = undefined;
        if (sameContent(first.body, body)) stored = first.created;
        else {
          target = found = first.created;
          sent = true;
          if (guard.isOpen()) {
            setInitial(fromQuiz(found));
            goOn(found);
          }
        }
      }
      if (target) {
        const { id: of, state } = target;
        const read = () => getQuizWithAnswers(of!);
        const version = await nextVersion(read, target.version, unknownRef.current, lostRef.current);
        sent = true;
        stored = await sendSave(
          () => updateQuiz(of!, { ...body, version }),
          read,
          { version, state, holds: (saved) => sameQuiz(saved, body) },
          lostRef,
        );
        unknownRef.current = undefined;
      }
      stored = stored!;
      const id = stored.id ?? '';
      let current = stored;
      if (intent === 'publish' && !published) {
        const version = stored.version ?? 1;
        const outcome = await publishSaved(
          () => publishQuiz(id, { version }),
          () => getQuizWithAnswers(id),
          version,
        );
        if (outcome !== 'published') {
          if (!guard.isOpen()) await keepTyped(stored);
          else if (!editing) stay(stored, body, from);
          return publishUnsettled(id, version, outcome === 'unknown', body.name);
        }
        current = { ...stored, state: 'published', version: version + 1 };
      }
      if (typed() && guard.isOpen()) {
        stay(current, body, from);
        const title = intent === 'publish' ? t('toast.publishedEarlier') : t('toast.savedEarlier');
        return showToast({ tone: 'warning', title });
      }
      void invalidate(id);
      const keeps = await keepTyped(current);
      showToast({
        tone: 'success',
        title: intent === 'publish' ? t('toast.published') : editing ? t('toast.saved') : t('toast.created'),
        // #574: a save that ends after the editor was left names the quiz.
        ...(guard.isOpen() ? null : { description: keeps ? t('left.draft', { name: body.name }) : body.name }),
      });
      guard.release(hrefs.detail(base, id));
    } catch (error) {
      setSaving(null);
      if (stored?.id) {
        // Stored, only publishing failed (or was refused): the editor goes on from the stored version with the server's
        // findings at the questions; a second save from the old one would meet VERSION_CONFLICT or a duplicate quiz.
        // Deleted since the save: the edit page reads it and says so.
        const gone = isApiError(error) && error.status === 404;
        const failures = isApiError(error) && error.errors?.length ? serverFindings(error.errors, error.code) : [];
        if (guard.isOpen() && !gone) {
          stay(stored, body, from);
          setPublishFailed(true);
          setRefused(failures);
          open(failures);
          if (failures.length > 0) setBlocked('publish');
          if (typed()) showToast({ tone: 'warning', title: t('toast.savedEarlier') });
          return;
        }
        void invalidate(stored.id);
        if (gone) localDraft.clear({ offered: true });
        else await keepTyped(stored);
        // #574: the editor was left meanwhile. The author stays where they are.
        if (!guard.isOpen()) {
          const title = gone ? t('reloadFailed.gone') : t('publishFailed.title');
          return showToast({ tone: 'warning', title, description: body.name });
        }
        guard.release(hrefs.edit(base, stored.id), undefined, true);
      } else if (!guard.isOpen()) {
        // #584: nothing on screen shows the failure any more. Without an answer the quiz may be saved all the same.
        const title = !sent
          ? t('left.notSaved')
          : !isApiError(error) || isUnanswered(error)
            ? t('left.saveUnknown')
            : error.code === 'VERSION_CONFLICT'
              ? t('left.saveConflict')
              : t('left.notSaved');
        const kept = await keepText();
        showToast({ tone: 'warning', title, description: kept ? t('left.draft', { name: body.name }) : body.name });
      } else if (isApiError(error) && error.code === 'VERSION_CONFLICT') {
        setKept(await keepText());
        setMoved(!sent);
        setConflict(button);
      } else if (isApiError(error) && error.status === 422 && error.errors?.length) {
        const refusedBy = serverFindings(error.errors, error.code);
        setRefused(refusedBy);
        setSaveError(error);
        refuse(intent, refusedBy);
      } else setSaveError(error);
    }
  }

  const picked = draft.questions.find((q) => q.uid === picking);
  const pickedModelId = picked?.type === 'TEXTURE_CLICK' && picked.modelId ? picked.modelId : null;
  const blockedFindings = blocked ? blocking(findings, blocked, published) : [];
  const saveUnknown = isApiError(saveError) && saveError.code === 'SAVE_UNKNOWN';
  /** The title says no more than the text: a create without a known result may have been stored too. */
  const resultUnknown = saveUnknown || (isApiError(saveError) && saveError.code === 'CREATE_UNKNOWN');
  // A refusal with findings is said by the "blocked" notice; any other failure by its own, also next to it (#638).
  const refusal = isApiError(saveError) && saveError.status === 422 && Boolean(saveError.errors?.length);
  const errorText = (error: unknown) => {
    const code = isApiError(error) ? error.code : '';
    return code === 'CREATE_UNKNOWN'
      ? t('createUnknown.text')
      : code === 'CREATE_STALE'
        ? t('createStale.text')
        : saveUnknown
          ? isServerFault(saveError)
            ? t('common:saveServerFault')
            : t('saveUnknown.text')
          : code === 'NOT_SAVED'
            ? t('notSaved.text')
            : problemText(error);
  };
  const total = draft.questions.length;
  const points = totalPoints(draft);

  const items: CheckItem[] = findings.map((f, index) => ({
    id: `${f.blocks}-${f.code}-${f.pointer}-${index}`,
    severity: f.blocks === 'save' || published ? 'error' : 'warning',
    text: sentence(f),
    link: { label: t('check.goTo'), onPress: () => showFinding(f.pointer) },
  }));
  if (!check.modelsReady)
    items.push({
      id: 'models-checking',
      severity: 'ok',
      text: check.modelsUnknown ? t('check.modelsUnknown') : t('check.checkingModels'),
    });
  else if (findings.length === 0) items.push({ id: 'all-ok', severity: 'ok', text: t('check.ok') });

  const questionsError = messages.get('/questions');
  const title = editing ? t('edit.title') : t('create.title');
  const publishLabel = published ? t('bar.savePublished') : t('bar.publish');
  const cancel = () => guard.go(quiz?.id ? hrefs.detail(base, quiz.id) : hrefs.list(base));
  const cancelAction = {
    id: 'cancel',
    label: t('bar.cancel'),
    onAction: cancel,
    control: (
      <Button variant="quiet" onPress={cancel}>
        {t('bar.cancel')}
      </Button>
    ),
  };

  return (
    <Page title={title}>
      <div className={styles.editor} ref={rootRef}>
        {/* One notice about where the form's content comes from, the newest event's: a failed read of the current
            version, the restored local draft, or the loaded current version. */}
        {reloadFailed ? (
          <div ref={reloadFailedRef} tabIndex={-1}>
            {/* Focused instead of announced, like the notices below: read once. A refused read cannot be retried: the
                way out is the one of the page's own load error, the quiz list (the edits stay in the form until then). */}
            <Notification
              tone="danger"
              live="off"
              title={reloadFailed.reason === 'forbidden' ? t('load.notOwner.title') : t('reloadFailed.title')}
              action={
                reloadFailed.reason !== 'other' ? (
                  <Link to={hrefs.list(base)}>{t('load.list')}</Link>
                ) : (
                  <Button
                    variant="secondary"
                    isPending={reloading}
                    pendingLabel={t('load.loading')}
                    onPress={() => void loadCurrent()}
                  >
                    {t('common.retry')}
                  </Button>
                )
              }
            >
              {reloadFailed.reason === 'gone'
                ? `${t('reloadFailed.gone')} `
                : reloadFailed.reason === 'forbidden'
                  ? `${t('load.notOwner.text')} `
                  : null}
              {t('reloadFailed.text')}
            </Notification>
          </div>
        ) : restored && !publishFailed ? (
          <div ref={restoredRef} tabIndex={-1}>
            <Notification tone="info" live="off" title={t('restored.title')}>
              {t('restored.text')}
            </Notification>
          </div>
        ) : reloaded && !publishFailed ? (
          <div ref={reloadedRef} tabIndex={-1}>
            {/* Focused instead of announced, like the notice of a failed publish: read once. It comes before the
                offer of the local draft, so reading on from it reaches the unsaved edits the reload set aside. */}
            <Notification tone="info" live="off" title={t('reloaded.title')}>
              {t('reloaded.text')}
            </Notification>
          </div>
        ) : null}

        {localDraft.offer ? (
          <LocalDraftOffer
            // The next offer is a new notice: a second press meant for this one does not answer it.
            key={localDraft.offer.savedAt}
            title={t('localDraft.title', { when: format.dateTime(new Date(localDraft.offer.savedAt)) })}
            warning={
              localDraft.offer.failed
                ? t('localDraft.failed')
                : localDraft.offer.outdated
                  ? t('localDraft.outdated')
                  : undefined
            }
            restoreLabel={t('localDraft.restore')}
            discardLabel={t('localDraft.discard')}
            onRestore={localDraft.restore}
            onDiscard={() => {
              localDraft.discard();
              // #443: the offer goes with its button; the keyboard goes to the form's first field, not to <body>.
              setFocus({ kind: 'field', candidates: ['/name'] });
            }}
          />
        ) : null}

        {publishFailed ? (
          <div ref={publishFailedRef} tabIndex={-1}>
            {/* Focused instead of announced (#385): as an alert it would be read a second time. */}
            <Notification tone="warning" live="off" title={t('publishFailed.title')}>
              {t('publishFailed.text')}
            </Notification>
          </div>
        ) : null}

        {takesLong ? (
          <Notification tone="warning" title={t('common:save.slow.title')}>
            <p>{t('common:save.slow.text')}</p>
          </Notification>
        ) : null}
        {saveError && !(blocked && refusal) ? (
          <div ref={revealNotice}>
            <Notification tone="danger" title={resultUnknown ? t('left.saveUnknown') : t('saveFailed')}>
              {errorText(saveError)}
            </Notification>
          </div>
        ) : null}

        <CheckPanel
          title={t('check.title')}
          subtitle={t('check.subtitle')}
          items={items}
          summary={(counts) => t('check.summary', counts)}
          severityLabels={{
            error: t('check.severity.error'),
            warning: t('check.severity.warning'),
            ok: t('check.severity.ok'),
          }}
          hint={t('check.hint')}
        />

        <div className={styles.sections}>
          <BasicsPanel
            draft={draft}
            onChange={patch}
            messages={messages}
            chapter={
              draft.chapterId
                ? {
                    id: draft.chapterId,
                    name: chapterGone
                      ? t('basics.chapterGone')
                      : (linkedName ?? otherName(draft.chapterId) ?? draft.chapterId),
                  }
                : null
            }
            onChapter={(chapter) => {
              // The same one confirmed again says nothing new about it.
              if (chapter?.id !== draft.chapterId) setPickedChapter(chapter);
              patch({ chapterId: chapter?.id ?? null });
            }}
            chaptersFailed={chapterList.isError}
          />

          <section className={styles.questions} aria-labelledby={`${baseId}-questions`}>
            <div className={styles.panelHead}>
              <h2 id={`${baseId}-questions`} className={styles.panelTitle}>
                {t('questions.title')}
              </h2>
              <span className={styles.muted}>{t('bar.summary', { questions: total, points })}</span>
            </div>
            {questionsError ? <p className={styles.error}>{questionsError}</p> : null}
            {total === 0 ? <p className={styles.muted}>{t('questions.empty')}</p> : null}
            {draft.questions.map((question, index) => (
              <QuestionCard
                key={question.uid}
                question={question}
                index={index}
                total={total}
                expanded={expanded.has(question.uid)}
                bad={badQuestions.has(index)}
                messages={messages}
                cardFindings={cardFindings(index)}
                model={question.type === 'TEXTURE_CLICK' ? models.get(question.modelId) : undefined}
                pickedName={question.type === 'TEXTURE_CLICK' ? pickedNames[question.modelId] : undefined}
                sceneOpen={scenes.includes(question.uid)}
                announce={setAnnouncement}
                onChange={(next) => setQuestion(question.uid, next)}
                onToggle={() => toggle(question.uid)}
                onRemove={() => removeQuestion(index)}
                onDuplicate={() => duplicateQuestion(index)}
                onMove={(to) => moveQuestion(index, to)}
                onChooseModel={() => setPicking(question.uid)}
                onToggleScene={() => toggleScene(question.uid)}
              />
            ))}
            <Field pointer={ADD_ANCHOR}>
              <div className={styles.addPanel}>
                <div className={styles.addType}>
                  <NativeSelect
                    pointer="add-question-type"
                    label={t('questions.add.type')}
                    options={QUESTION_TYPES.map((type) => ({ id: type, label: typeLabel(t, type) }))}
                    value={newType}
                    onChange={(id) => setNewType(id as QuestionType)}
                  />
                </div>
                <Button isDisabled={total >= QUIZ_LIMITS.questionsMax} onPress={() => addQuestion(newType)}>
                  {t('questions.add.button')}
                </Button>
              </div>
            </Field>
          </section>
        </div>
        <SaveBar
          label={t('bar.label')}
          status={
            <>
              {editing ? (
                <StatusBadge
                  tone={published ? 'success' : 'neutral'}
                  label={published ? t('bar.state.published') : t('bar.state.draft')}
                />
              ) : null}
              <span>{editing ? t('bar.editing') : t('bar.new')}</span>
              {dirty ? <span className={styles.muted}>{`· ${t('bar.dirty')}`}</span> : null}
            </>
          }
          summary={
            <>
              <span>{t('bar.summary', { questions: total, points })}</span>
              {errorsNow.length > 0 ? (
                <span className={styles.danger}>
                  {t('check.summary', { errors: errorsNow.length, warnings: warningsNow.length })}
                </span>
              ) : null}
            </>
          }
          notices={
            blocked && (blockedFindings.length > 0 || refusal) ? (
              <div ref={blockedRef} tabIndex={-1}>
                <Notification
                  tone="danger"
                  title={blocked === 'publish' ? t('blocked.titlePublish') : t('blocked.titleSave')}
                >
                  {blockedFindings.length > 0 ? (
                    <>
                      <ul className={styles.dialogList}>
                        {blockedFindings.slice(0, 5).map((f) => (
                          <li key={`${f.pointer}-${f.code}-${findingText(t, f)}`}>
                            {/* A link for where it leads: to the field, without an address of its own. */}
                            <a
                              className={styles.findingLink}
                              href={`#${f.pointer}`}
                              onClick={(event) => {
                                event.preventDefault();
                                showFinding(f.pointer);
                              }}
                            >
                              {findingText(t, f)}
                            </a>
                          </li>
                        ))}
                      </ul>
                      {t('blocked.text')}
                    </>
                  ) : (
                    errorText(saveError)
                  )}
                </Notification>
              </div>
            ) : null
          }
          // With two buttons only there is room for both; a draft has three.
          more={[{ ...cancelAction, inMenu: !published }]}
        >
          {published ? null : (
            <Button
              variant="secondary"
              data-save-button="draft"
              isPending={busy === 'save'}
              pendingLabel={t('bar.saving')}
              isDisabled={busy !== null}
              onPress={() => void requestSave('save')}
            >
              {t('bar.saveDraft')}
            </Button>
          )}
          <Button
            data-save-button="main"
            isPending={busy === 'publish'}
            pendingLabel={t('bar.saving')}
            isDisabled={busy !== null}
            onPress={() => void requestSave(published ? 'save' : 'publish')}
          >
            {publishLabel}
          </Button>
        </SaveBar>
      </div>

      <div className={styles.visuallyHidden} role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>

      <ModelDialog
        isOpen={picking !== null}
        {...(pickedModelId ? { selectedId: pickedModelId } : {})}
        onClose={() => setPicking(null)}
        onSelect={(model) => {
          const uid = picking;
          setPicking(null);
          if (!uid) return;
          setPickedNames((names) => ({ ...names, [model.id]: model.name }));
          update((d) => ({
            ...d,
            questions: d.questions.map((q) =>
              q.uid === uid && q.type === 'TEXTURE_CLICK' ? { ...q, modelId: model.id, textureId: '', areaId: '' } : q,
            ),
          }));
          setScenes((current) => (current.includes(uid) ? current : [...current, uid].slice(-MAX_SCENES)));
        }}
      />

      <LazyDialog
        isOpen={conflict !== null}
        // "Zůstat v editoru", the close button or Escape: back to the button whose save met the conflict.
        onOpenChange={(isOpen) => !isOpen && closeConflict()}
        role="alertdialog"
        title={unsettled?.unknown ? t('publishUnknown.title') : t('conflict.title')}
        closeLabel={t('conflict.close')}
        actions={(close) => (
          <>
            <Button variant="secondary" onPress={close}>
              {t('conflict.back')}
            </Button>
            <Button
              onPress={() => {
                closeConflict();
                void loadCurrent();
              }}
            >
              {t('conflict.reload')}
            </Button>
          </>
        )}
      >
        {unsettled ? (
          <p>{unsettled.unknown ? t('publishUnknown.text') : t('publishConflict.text')}</p>
        ) : (
          <>
            <p>{moved ? t('conflict.movedText') : t('conflict.text')}</p>
            {kept || dirty ? <p>{kept ? t('conflict.reloadNote') : t('conflict.lostNote')}</p> : null}
          </>
        )}
      </LazyDialog>

      <LeaveGuardDialog
        isOpen={guard.pending !== null}
        title={t('leave.title')}
        text={published ? t('leave.textPublished') : t('leave.text')}
        closeLabel={t('leave.close')}
        stayLabel={t('leave.stay')}
        leaveLabel={t('leave.leave')}
        saveLabel={published ? t('leave.savePublished') : t('leave.saveDraft')}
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
        onSave={() => void guard.saveThenLeave(() => requestSave('save'))}
      />
    </Page>
  );
}
