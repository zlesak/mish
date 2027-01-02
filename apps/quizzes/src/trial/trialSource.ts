// The attempt of a trial (QZ-080, ASM-090): it lives in this page only. The answers are held here, the score comes from
// the server, which keeps nothing either; leaving or reloading the page starts anew.
import { ApiError, isApiError } from '@mish/api-client';
import { createIdempotencyKey } from '@mish/api-client/idempotency';
import {
  scoreQuizTrial,
  startQuizTrial,
  type Attempt,
  type QuizResult,
  type QuizTrial,
  type QuizTrialResult,
  type SavedAnswer,
} from '@mish/api-client/assessment';
import type { AttemptSource } from '../player/source';

/** Why a trial ends at the hand-in without a score. */
export type TrialEnd =
  /** The quiz does not show its answers to this teacher (ASM-091). */
  | 'unscored'
  /** The quiz is not the one the trial was started from (ASM-092). */
  | 'changed'
  /** It was deleted meanwhile. */
  | 'gone'
  /** Students cannot start it any more, and neither can this teacher try it (QZ-080). */
  | 'broken';

export interface TrialEvents {
  onEnded: (why: TrialEnd) => void;
  /** The score came. */
  onScored: (result: QuizTrialResult) => void;
}

export function createTrial(
  trial: QuizTrial,
  said: NonNullable<AttemptSource['trial']>,
  events: TrialEvents,
): { attempt: Attempt; source: AttemptSource } {
  const id = `trial-${createIdempotencyKey().keyFor(trial.quizId)}`;
  const startedAt = Date.now();
  const deadline = trial.timeLimit > 0 ? startedAt + trial.timeLimit * 60_000 : null;
  const saved = new Map<string, SavedAnswer>();

  const timing = () => ({
    startedAt: new Date(startedAt).toISOString(),
    deadline: deadline === null ? null : new Date(deadline).toISOString(),
    serverNow: new Date().toISOString(),
    remainingSeconds: deadline === null ? null : Math.max(0, Math.ceil((deadline - Date.now()) / 1000)),
  });
  const attempt = (): Attempt => ({
    ...timing(),
    attemptId: id,
    quizId: trial.quizId,
    number: 1,
    state: 'in-progress',
    questionCount: trial.questions.length,
    answeredCount: saved.size,
    resultId: null,
    passPercent: trial.passPercent,
    quizName: trial.quizName,
    timeLimit: trial.timeLimit,
    maxAttempts: null,
    attemptsUsed: 1,
    questions: trial.questions,
    savedAnswers: [...saved.values()],
  });

  const source: AttemptSource = {
    trial: said,
    read: () => Promise.resolve(attempt()),
    save: (questionId, { clientSeq, answer }) => {
      if (clientSeq > (saved.get(questionId)?.savedSeq ?? -1))
        saved.set(questionId, { questionId, savedSeq: clientSeq, answer });
      return Promise.resolve({ ...timing(), questionId, savedSeq: saved.get(questionId)!.savedSeq, stored: true });
    },
    submit: async ({ answers }) => {
      // The player takes a 409 for an attempt closed elsewhere and retries what may pass; this is neither, and the
      // page has already taken the player away.
      const end = (why: TrialEnd) => {
        events.onEnded(why);
        return new ApiError({ type: 'about:blank', title: '', status: 410, code: 'NOT_FOUND' });
      };
      if (!trial.scored) throw end('unscored');
      const final = new Map<string, unknown>([...saved.values()].map((a) => [a.questionId, a.answer]));
      for (const a of answers) final.set(a.questionId, a.answer);
      let result: QuizTrialResult;
      try {
        result = await scoreQuizTrial({
          quizId: trial.quizId,
          quizVersion: trial.quizVersion,
          presentation: trial.questions.map((q) => ({
            questionId: q.questionId,
            ...('items' in q ? { order: q.items.map((i) => i.itemId) } : {}),
            ...('rightItems' in q ? { order: q.rightItems.map((i) => i.itemId) } : {}),
            ...('letters' in q ? { colors: q.letters.map((l) => l.color).join('') } : {}),
          })),
          answers: [...final].map(([questionId, answer]) => ({ questionId, answer })) as Parameters<
            typeof scoreQuizTrial
          >[0]['answers'],
        });
      } catch (error) {
        if (!isApiError(error)) throw error;
        // ASM-091: the quiz may have stopped showing its answers meanwhile; a new start says whether that is why.
        if (error.status === 403) {
          // eslint-disable-next-line mish/no-dropped-rejection -- the refusal of the score is shown instead
          const now = await startQuizTrial({ quizId: trial.quizId }).catch(() => undefined);
          throw now?.scored === false ? end('unscored') : error;
        }
        if (error.status === 404) throw end('gone');
        if (error.status === 409) throw end('changed');
        throw error.code === 'QUIZ_NEEDS_REPAIR' ? end('broken') : error;
      }
      events.onScored(result);
      return {
        ...result,
        showsCorrectAnswers: true,
        id,
        attemptId: id,
        quizId: trial.quizId,
        name: trial.quizName,
        attemptNumber: 1,
        userId: '',
        chapterId: trial.chapterId,
        chapterName: trial.chapterName,
        completion: 'submitted',
        created: new Date().toISOString(),
      } satisfies QuizResult;
    },
  };
  return { attempt: attempt(), source };
}
