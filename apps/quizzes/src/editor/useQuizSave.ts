// The save of the quiz editor (#553): the check before it, saving and publishing, a new quiz's create, conflicts and
// answers that are lost, what becomes of an editor that stays or was left, and reading the current version again. The
// state is saveState.ts.
import { useReducer, useRef, type RefObject } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  createdItem,
  isApiError,
  nextVersion,
  publishSaved,
  sameContent,
  sendCreate,
  sendSave,
  type LostSave,
  type OpenCreate,
  useTakesLong,
} from '@mish/api-client';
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
import { useTranslation } from '@mish/i18n';
import { toastSaved, useSaveRun, warnLeft, warnLeftSave } from '@mish/remote-kit/save';
import { useLeaveGuard } from '@mish/ui/leave-guard';
import { useLocalDraft } from '@mish/ui/local-draft';
import { SAME_PAGE_STATE } from '@mish/ui/page';
import { showToast } from '@mish/ui/toast';
import { useViewer } from '../common/viewer';
import { hrefs } from '../routes';
import { blocking, checkDraft, serverFindings, type EditorFinding } from './check';
import { sameQuiz, toInput, withStoredIds, type Draft } from './draft';
import { errorOf, saveStateReducer, savingOf, startSaveState, type Intent, type ReloadResult } from './saveState';
import { modelStatuses } from './useModels';
import type { useQuizCheck } from './useQuizCheck';
import type { useQuizDraft } from './useQuizDraft';

/** The part of the form's props that the save works with. */
export interface QuizSaveProps {
  /** The stored quiz; absent while a new one is written. */
  quiz?: QuizWithAnswers;
  basePath: string;
  reload: () => Promise<ReloadResult>;
  /** The local draft the form started again from ("Obnovit"). */
  restored: Draft | undefined;
  /** A save has already left the editor open. */
  stayed: boolean;
  onRestore: (body: Draft) => void;
  onStay: (saved: QuizWithAnswers) => void;
  onCreated: (id: string) => void;
  unknownRef: RefObject<number | undefined>;
  lostRef: RefObject<LostSave<QuizWithAnswers> | undefined>;
  createRef: RefObject<OpenCreate<QuizInput> | undefined>;
}

export function useQuizSave(
  props: QuizSaveProps,
  form: ReturnType<typeof useQuizDraft>,
  data: ReturnType<typeof useQuizCheck>,
) {
  const { quiz, basePath, reload, restored, stayed, onRestore, onStay, onCreated, unknownRef, lostRef, createRef } =
    props;
  const { initial, draft, draftRef, changed } = form;
  const { check, models, chapterExists } = data;
  const { t } = useTranslation('quiz-editor');
  const navigate = useNavigate();
  const viewer = useViewer();
  const queryClient = useQueryClient();
  const editing = quiz !== undefined;
  const published = quiz?.state === 'published';

  const [state, dispatch] = useReducer(saveStateReducer, startSaveState);
  const saving = savingOf(state.status);
  // The latest press of a save button: an earlier one still reading the models is dropped.
  const pressRef = useRef(0);
  const running = useSaveRun();
  // #638: after a save that failed, back to the pressed button.
  const pressedButtonRef = useRef<'draft' | 'main'>('main');

  const dirty = saving === null && changed;
  // #715: a save on its way is unsaved work until the server has answered.
  const sending = saving !== null;
  const guard = useLeaveGuard(dirty, navigate, sending, state.conflict !== null);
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
    offerEnabled: !restored && !stayed,
    equals: (a, b) => sameQuiz(toInput(a), toInput(b)),
    openCreate: createRef,
    onRestore,
  });
  async function loadCurrent() {
    dispatch({ type: 'reloadStarted' });
    const result = await reload();
    // A loaded new version starts another editor; this one only says when nothing was loaded.
    dispatch(result.loaded ? { type: 'reloadEnded' } : { type: 'reloadEnded', failed: { error: result.error } });
  }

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

  function refuse(intent: Intent, found: readonly EditorFinding[]) {
    dispatch({ type: 'saveRefused', intent });
    form.openCards(found.map((f) => f.pointer));
  }

  /** The form goes on over the stored quiz; a new one takes the address of its edit page. */
  function goOn(saved: QuizWithAnswers) {
    onStay(saved);
    if (editing) return;
    onCreated(saved.id!);
    guard.replace(hrefs.edit(basePath, saved.id!), SAME_PAGE_STATE);
  }

  /**
   * The editor stays open: the saved version is the stored state, what was typed since `from` was sent is unsaved. A new
   * quiz takes the address of its edit page.
   */
  function stay(saved: QuizWithAnswers, body: QuizInput, from: Draft) {
    void invalidate(saved.id!, true);
    form.stayedAfterSave(from, body, saved);
    goOn(saved);
    dispatch({ type: 'saveEnded' });
  }

  /** The quiz is saved; publishing met someone else's change, or its result could not be read. */
  async function publishUnsettled(id: string, version: number, unknown: boolean, name: string) {
    void invalidate(id, true);
    dispatch({ type: 'saveEnded' });
    if (unknown) unknownRef.current = version;
    if (!guard.isOpen()) {
      // Unknown also when the quiz was deleted meanwhile, so nothing says it is saved.
      const title = unknown ? t('publishUnknown.title') : t('publishConflict.title');
      return warnLeft(title, name);
    }
    // A new quiz's text is on the server; a stored one's is kept for the version the author may load next.
    if (editing) await localDraft.keep();
    dispatch({ type: 'conflictMet', conflict: { about: 'publish', unknown } });
  }

  const save = (intent: Intent, body: typeof check.body) => running.run(() => write(intent, body));

  async function write(intent: Intent, body: typeof check.body) {
    const button = intent === 'save' && !published ? 'draft' : 'main';
    pressedButtonRef.current = button;
    // Also takes back what was said about an earlier publish.
    dispatch({ type: 'saveStarted', intent });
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
            form.findOlderCreate(found);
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
      // Who sees the quiz published just now, as the detail says it after its "Publikovat".
      const seenBy = body.chapterId ? t('toast.seenBy.chapter') : t('toast.seenBy.everybody');
      if (typed() && guard.isOpen()) {
        stay(current, body, from);
        const title = intent === 'publish' ? t('toast.publishedEarlier') : t('toast.savedEarlier');
        return showToast({ tone: 'warning', title, ...(intent === 'publish' ? { description: seenBy } : null) });
      }
      void invalidate(id);
      const keeps = await keepTyped(current);
      const title = intent === 'publish' ? t('toast.published') : editing ? t('toast.saved') : t('toast.created');
      // For an author who has left, the message also names the quiz.
      const which = keeps ? t('left.draft', { name: body.name }) : body.name;
      if (intent === 'publish') {
        const description = guard.isOpen() ? seenBy : `${which} · ${seenBy}`;
        showToast({ tone: 'success', title, description });
      } else toastSaved(title, guard.isOpen(), which);
      guard.release(hrefs.detail(basePath, id));
    } catch (error) {
      dispatch({ type: 'saveEnded' });
      if (stored?.id) {
        // Stored, only publishing failed (or was refused): the editor goes on from the stored version with the server's
        // findings at the questions; a second save from the old one would meet VERSION_CONFLICT or a duplicate quiz.
        // Deleted since the save: the edit page reads it and says so.
        const gone = isApiError(error) && error.status === 404;
        const failures =
          isApiError(error) && error.errors?.length ? serverFindings(error.errors, error.code, 'publish') : [];
        if (guard.isOpen() && !gone) {
          stay(stored, body, from);
          form.showRefused(failures);
          form.openCards(failures.map((f) => f.pointer));
          dispatch({ type: 'publishFailed', found: failures.length > 0 });
          if (typed()) showToast({ tone: 'warning', title: t('toast.savedEarlier') });
          return;
        }
        void invalidate(stored.id);
        if (gone) localDraft.clear({ offered: true });
        else await keepTyped(stored);
        // #574: the editor was left meanwhile. The author stays where they are.
        if (!guard.isOpen()) {
          const title = gone ? t('reloadFailed.gone') : t('publishFailed.title');
          return warnLeft(title, body.name);
        }
        guard.release(hrefs.edit(basePath, stored.id), undefined, true);
      } else if (!guard.isOpen()) {
        // #584: nothing on screen shows the failure any more. Without an answer the quiz may be saved all the same.
        const texts = {
          notSaved: t('left.notSaved'),
          saveUnknown: t('left.saveUnknown'),
          saveConflict: t('left.saveConflict'),
        };
        const kept = await keepText();
        warnLeftSave(error, sent, texts, kept ? t('left.draft', { name: body.name }) : body.name);
      } else if (isApiError(error) && error.code === 'VERSION_CONFLICT') {
        const kept = await keepText();
        dispatch({ type: 'conflictMet', conflict: { about: 'write', from: button, moved: !sent, kept } });
      } else if (isApiError(error) && error.status === 422 && error.errors?.length) {
        const refusedBy = serverFindings(error.errors, error.code);
        form.showRefused(refusedBy);
        dispatch({ type: 'saveFailed', error });
        refuse(intent, refusedBy);
      } else dispatch({ type: 'saveFailed', error });
    }
  }

  async function requestSave(intent: Intent) {
    if (running.isRunning()) return;
    dispatch({ type: 'saveAsked' });
    form.forgetRefused();
    const press = ++pressRef.current;
    let { body, findings: found } = check;
    let blockers = blocking(found, intent, published);
    if (blockers.some((f) => f.code === 'MODEL_NOT_PUBLISHED')) {
      // #580: the model may have been published elsewhere since it was read.
      dispatch({ type: 'modelsReadStarted', intent });
      const now = new Map(models);
      await Promise.all(
        [...models].map(async ([id, m]) => {
          const model = (await m.refetch?.())?.data;
          if (model) now.set(id, { status: 'ready', model });
        }),
      );
      dispatch({ type: 'modelsReadEnded' });
      if (!guard.isOpen() || press !== pressRef.current) return;
      // What is in the form now, typed during the read too.
      ({ body, findings: found } = checkDraft({ draft: draftRef.current, models: modelStatuses(now), chapterExists }));
      blockers = blocking(found, intent, published);
    }
    if (blockers.length > 0) return refuse(intent, blockers);
    await save(intent, body);
  }

  return {
    state,
    saving,
    /** What the pressed button does now: a save, or the read of the models before it. */
    busy: saving ?? state.reading,
    error: errorOf(state.status),
    dirty,
    sending,
    guard,
    takesLong,
    localDraft,
    requestSave,
    loadCurrent,
    closeConflict: () => dispatch({ type: 'conflictClosed' }),
    pressedButton: () => pressedButtonRef.current,
  };
}
