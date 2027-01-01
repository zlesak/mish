// The save of the quiz editor (#553): the check before it, what the editor holds between saves and reading the current
// version again. The save itself is quizWrite.ts, the state saveState.ts.
import { useReducer, useRef, type RefObject } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { type LostSave, type OpenCreate, useTakesLong } from '@mish/api-client';
import {
  getGetQuizQueryKey,
  getGetQuizSummaryQueryKey,
  getGetQuizWithAnswersQueryKey,
  getListQuizzesQueryKey,
  type QuizInput,
  type QuizWithAnswers,
} from '@mish/api-client/quizzes';
import { useTranslation } from '@mish/i18n';
import { useSaveRun } from '@mish/remote-kit/save';
import { useLeaveGuard } from '@mish/ui/leave-guard';
import { useLocalDraft } from '@mish/ui/local-draft';
import { useViewer } from '../common/viewer';
import { blocking, checkDraft } from './check';
import { sameQuiz, toInput, type Draft } from './draft';
import { refuseSave, writeQuiz, type QuizWrite } from './quizWrite';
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
  const { quiz, reload, restored, stayed, onRestore, createRef } = props;
  const { initial, draft, draftRef, changed } = form;
  const { check, models, chapterExists } = data;
  const { t } = useTranslation('quiz-editor');
  const navigate = useNavigate();
  const viewer = useViewer();
  const queryClient = useQueryClient();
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

  /** What one save works with, as the press that started it sees it. */
  const context = (): QuizWrite => ({
    props,
    form,
    guard,
    localDraft,
    t,
    dispatch,
    invalidate,
    pressedButtonRef,
  });
  const save = (intent: Intent, body: typeof check.body) => running.run(() => writeQuiz(context(), intent, body));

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
    if (blockers.length > 0) return refuseSave(context(), intent, blockers);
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
