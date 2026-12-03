// Learning events of `assessment` (ADR 0008 R71, R72, R79; ASM-066, AN-012…AN-014): what a started and a completed
// attempt tell the `analytics` module, as LearningRecordInput for the kit's LearningEventPublisher. Pure functions: the
// service calls them inside the transaction of the business write and hands the result to the publisher there.
//
// What is never here (AN-001, AN-002): `sub` (the publisher turns it into the pseudonym), `attemptId` and `resultId`
// (each would join the record to `assessment_attempts.userId` without the key – the attempt's number stands in), and
// anything a person wrote: the text of an open answer, its acceptable answers, question or item texts. Answers and keys
// are carried only as closed tokens – item ids, `left=right` pairs, the colour of a texture area.
import {
  CLOSED_TOKEN,
  MAX_QUESTIONS_PER_STATEMENT,
  MAX_TOKENS_PER_ANSWER,
  type LearningEventData,
  type LearningRecordInput,
  type Principal,
} from '@mish/service-kit';
import type { Answer, CorrectAnswer } from '@mish/quiz-core';
import type { GradedItem } from '@mish/quiz-core/grading';
import type { AttemptDocument, ResultDocument, SavedAnswerDoc } from './attempt';

/**
 * AN-012: learning records exist only for a signed-in student who is neither teacher nor admin (a teacher trying out
 * their own quiz would skew its analytics). Decided once, when the attempt starts, and kept on the attempt
 * (`LearnerMark`), because the close job that may end it later has no principal.
 */
export function isLearner(principal: Principal): boolean {
  return principal.roles.has('student') && !principal.roles.has('teacher') && !principal.roles.has('admin');
}

/**
 * Stored on the attempt at its start: whether its owner was a learner then (AN-012). Not part of any response (every
 * response is built field by field). Missing = false: no record rather than a record of the wrong person.
 */
export interface LearnerMark {
  readonly learner?: boolean;
}

/** The upper bound of a duration in the statement schema (an attempt without a limit may run longer: then omitted). */
const MAX_DURATION_MS = 7 * 24 * 3600 * 1000;

type QuestionResult = NonNullable<NonNullable<LearningEventData['r']>['q']>[number];

/** startQuizAttempt with 201 (a new attempt, never the resumed one): `attempted` quiz with the attempt's number. */
export function attemptedRecord(attempt: AttemptDocument): LearningRecordInput {
  return {
    v: 'attempted',
    o: { t: 'quiz', id: attempt.quizId },
    c: context(attempt),
    ts: attempt.startedAt,
  };
}

/**
 * The one `completed` record of an attempt (AN-013), built where its result is written. `answers` are the answers the
 * close graded (for a submission: the saved ones with the final ones over them); `submitted` the questions whose answer
 * came with the submission itself rather than as its own save.
 *
 * R79 (`off`): the server knows nothing of the browser's offline queue (R65) – it only sees *when* and *how* an answer
 * arrived. An answer is flagged `off: true` when its time is the time the server received it in bulk rather than the
 * time the student gave it: it came in the submission body (the client sends there exactly the answers it could not
 * save, i.e. its offline queue) or it was saved after the deadline, inside the tolerance (a queue flushed late). Such a
 * `lastMs` does not count towards "ran out of time".
 */
export function completionRecord(
  attempt: AttemptDocument,
  result: ResultDocument,
  answers: Readonly<Record<string, SavedAnswerDoc>>,
  submitted: ReadonlySet<string>,
): LearningRecordInput {
  const startedAt = attempt.startedAt.getTime();
  const deadline = attempt.deadline?.getTime() ?? null;
  const q = result.items.slice(0, MAX_QUESTIONS_PER_STATEMENT).map((item): QuestionResult => {
    const saved = Object.hasOwn(answers, item.questionId) ? answers[item.questionId] : undefined;
    const resp = item.answer === null || item.outcome === 'unanswered' ? undefined : responseTokens(item, item.answer);
    const key = keyTokens(item, item.correctAnswer);
    const lastMs = saved === undefined ? undefined : duration(saved.savedAt.getTime() - startedAt);
    const off =
      saved !== undefined &&
      (submitted.has(item.questionId) || (deadline !== null && saved.savedAt.getTime() > deadline));
    return {
      id: item.questionId,
      o: item.outcome,
      ...(resp === undefined ? {} : { resp }),
      ...(key === undefined ? {} : { key }),
      ...(lastMs === undefined ? {} : { lastMs }),
      ...(off ? { off: true as const } : {}),
    };
  });
  const durationMs = duration(result.created.getTime() - startedAt);
  return {
    v: 'completed',
    o: { t: 'quiz', id: attempt.quizId },
    r: {
      completion: result.completion,
      score: Math.min(1, Math.max(0, result.percentage / 100)),
      ...(durationMs === undefined ? {} : { durationMs }),
      q,
    },
    c: context(attempt),
    ts: result.created,
  };
}

function context(attempt: AttemptDocument): NonNullable<LearningRecordInput['c']> {
  return {
    quizId: attempt.quizId,
    ...(attempt.chapterId === null ? {} : { chapterId: attempt.chapterId }),
    attempt: attempt.number,
  };
}

function duration(ms: number): number | undefined {
  return Number.isInteger(ms) && ms >= 0 && ms <= MAX_DURATION_MS ? ms : undefined;
}

/** The student's answer as closed tokens; undefined for an open answer (free text, AN-002). */
function responseTokens(item: GradedItem, answer: Answer): string[] | undefined {
  switch (answer.type) {
    case 'SINGLE_CHOICE':
      return closed([answer.itemId]);
    case 'MULTIPLE_CHOICE':
      return closed(answer.itemIds);
    case 'ORDERING':
      return closed(answer.order);
    case 'MATCHING':
      return closed(Object.entries(answer.matches).map(([l, r]) => `${l}=${r}`));
    case 'TEXTURE_CLICK':
      return closed([colorOf(item, answer.letter)]);
    case 'OPEN_TEXT':
      return undefined;
  }
}

/** The key as closed tokens; undefined for an open question (its acceptable answers are a teacher's text). */
function keyTokens(item: GradedItem, key: CorrectAnswer): string[] | undefined {
  switch (key.type) {
    case 'SINGLE_CHOICE':
      return closed([key.itemId]);
    case 'MULTIPLE_CHOICE':
      return closed(key.itemIds);
    case 'ORDERING':
      return closed(key.order);
    case 'MATCHING':
      return closed(Object.entries(key.matches).map(([l, r]) => `${l}=${r}`));
    case 'TEXTURE_CLICK':
      return closed([colorOf(item, key.letter)]);
    case 'OPEN_TEXT':
      return undefined;
  }
}

/** The letter of this attempt translated back to the area's colour (R50): letters differ between attempts, colours don't. */
function colorOf(item: GradedItem, letter: string): string {
  if (item.question.type !== 'TEXTURE_CLICK') return '';
  return item.question.letters.find((l) => l.letter === letter)?.color ?? '';
}

/**
 * Only closed tokens, all or nothing: a token that is not one (cannot happen with validated ids and colours) drops the
 * whole list instead of leaving a partial answer that would read as a different one, and instead of failing the
 * student's submission on the statement schema.
 */
function closed(tokens: readonly string[]): string[] | undefined {
  if (tokens.length > MAX_TOKENS_PER_ANSWER || !tokens.every((t) => CLOSED_TOKEN.test(t))) return undefined;
  return [...tokens];
}
