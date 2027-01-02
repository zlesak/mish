// Documents, input schemas and response shapes of the `assessment` module (docs/api/assessment.yaml, ADR 0006
// R44–R50). Every response is built field by field (a whitelist): the attempt document carries the answer key in its
// snapshot and the result document carries it as `correctAnswer` of each item, and neither may ever be spread into a
// response (S1, AUTH-025). The only way the key leaves the server is resultView with revealKey (R47).
import { z } from 'zod';
import { isEmptyAnswer, passPercentOf, type Answer } from '@mish/quiz-core';
import type { AttemptPlan, AttemptSnapshot, StudentQuestion } from '@mish/quiz-core/attempt';
import { resultView, type GradedItem } from '@mish/quiz-core/grading';
import { remainingSeconds } from './time';

export const ATTEMPTS_COLLECTION = 'assessment_attempts';
export const RESULTS_COLLECTION = 'assessment_results';
/** Projection quizId → ownerId (R49), fed by QuizChanged / QuizDeleted. */
export const QUIZ_OWNERS_COLLECTION = 'assessment_quiz_owners';

/** R52: accepted answer saves per attempt; over it 422 ANSWER_INVALID / ATTEMPT_WRITE_LIMIT (main 30. 11., k6 may tune). */
export const ATTEMPT_WRITE_LIMIT = 2000;

export type AttemptState = 'in-progress' | 'submitted' | 'closed';
export type Completion = 'submitted' | 'expired';

export interface SavedAnswerDoc {
  readonly seq: number;
  readonly answer: Answer;
  readonly savedAt: Date;
}

export interface AttemptDocument {
  _id: string;
  userId: string;
  quizId: string;
  number: number;
  state: AttemptState;
  startedAt: Date;
  deadline: Date | null;
  /** Snapshot of the quiz settings and names at the start (ASM-042, R47 for a deleted quiz). */
  timeLimit: number;
  maxAttempts: number | null;
  showCorrectAnswers: boolean;
  /** #1021: the quiz's limit at the start; missing = 60 (`passPercentOf`). */
  passPercent?: number;
  quizName: string;
  /** QZ-093: the quiz's date at the start; used only when the quiz is deleted before the attempt ends. */
  dueAt?: Date | null;
  chapterId: string | null;
  chapterName: string | null;
  /** WITH the answer key – server only. */
  snapshot: AttemptSnapshot;
  /** Shuffled order and letters (R41, R50), from a CSPRNG; never sent as such. */
  plan: AttemptPlan;
  /** questionId → the saved answer with the highest clientSeq (R48). Keys are snapshot questionIds (ID pattern). */
  answers: Record<string, SavedAnswerDoc>;
  writeCount: number;
  resultId: string | null;
  endedAt: Date | null;
}

export interface ResultDocument {
  _id: string;
  quizId: string;
  attemptId: string;
  attemptNumber: number;
  userId: string;
  /** Display name at submission, for sorting by student (#91); the response prefers the current name (R32). */
  userName: string | null;
  /** `normalizeSearchText(userName)`, '' without a name: the order by student (SRC-008). Written with `userName`. */
  userNameKey: string;
  /** Quiz name from the attempt snapshot (ASM-042). */
  name: string;
  /** `normalizeSearchText(name)` (SRC-008): the quiz name is searched and sorted by it. */
  nameKey: string;
  chapterId: string | null;
  chapterName: string | null;
  completion: Completion;
  maxScore: number;
  totalScore: number;
  percentage: number;
  /** #1021: the attempt's limit; missing = 60 (`passPercentOf`). */
  passPercent?: number;
  /** R47 for a deleted quiz: the setting at the start of the attempt. */
  showCorrectAnswers: boolean;
  /** Graded items; `correctAnswer` inside is the key – serialized only through resultView with revealKey. */
  items: GradedItem[];
  created: Date;
  /**
   * ASM-095: the quiz's date this attempt was handed in after, as it was set then; null or missing = in time or no date.
   * Kept, so a later change of the date moves no mark.
   */
  missedDueAt?: Date | null;
  /**
   * #383 (ASM-060, AN-020…AN-024): the attempt's AN-012 mark (`LearnerMark`, decided at its start by `isLearner`), copied
   * here when the result is written: only results with `learner: true` count in the quiz overview and the question
   * analysis, so a teacher's or an admin's trial does not skew them and a later role change does not rewrite them.
   * Required on every write; a result without it (none exist, D8) counts as staff. Never part of a response.
   */
  learner: boolean;
}

export interface QuizOwnerDocument {
  _id: string;
  ownerId: string | null;
  version: number;
  deleted: boolean;
}

// ------------------------------------------------------------------------------------------------------------- inputs

/** common.yaml `Id` and quiz.yaml `QuestionId`. */
export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const attemptStartSchema = z.object({ quizId: idSchema });

/**
 * AnswerSave. The answer itself is checked against the attempt by @mish/quiz-core `checkAnswer` (ASM-057), which also
 * copies only known fields; here only that it is there.
 */
export const answerSaveSchema = z.object({
  clientSeq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  answer: z.unknown().refine((v) => v !== undefined, 'required'),
});
export type AnswerSave = z.infer<typeof answerSaveSchema>;

export const attemptSubmitSchema = z.object({
  answers: z.array(z.object({ questionId: z.string().max(64), answer: z.unknown() })).max(100),
});
export type AttemptSubmit = z.infer<typeof attemptSubmitSchema>;

export const stateQuerySchema = z.object({ quizId: idSchema });
/** getQuizResultsOverview; `groupId` / `courseId` narrow it (PV-5, R87, resolved by ResultScope). */
export const overviewQuerySchema = z.object({
  quizId: idSchema,
  groupId: idSchema.optional(),
  courseId: idSchema.optional(),
});
/** listMyAttempts (ASM-065): the state is required and only `in-progress` exists in v1.1; at most 20 attempts. */
export const myAttemptsQuerySchema = z.object({
  state: z.literal('in-progress'),
  size: z.coerce.number().int().min(1).max(20).default(10),
});

// ---------------------------------------------------------------------------------------------------- response shapes

export const attemptLocation = (id: string) => `/api/attempts/${id}`;
export const resultLocation = (id: string) => `/api/results/${id}`;

/**
 * The contract's AttemptQuestion from the core's StudentQuestion: a texture question carries `textureId` on the
 * question and an AttemptModel without it. Built field by field.
 */
export function contractQuestion(q: StudentQuestion): Record<string, unknown> {
  const base = {
    questionId: q.questionId,
    number: q.number,
    type: q.type,
    questionText: q.questionText,
    points: q.points,
  };
  switch (q.type) {
    case 'SINGLE_CHOICE':
    case 'MULTIPLE_CHOICE':
      return { ...base, options: q.options.map((i) => ({ itemId: i.itemId, text: i.text })) };
    case 'OPEN_TEXT':
      return {
        ...base,
        ...(q.placeholder ? { placeholder: q.placeholder } : {}),
        ...(q.requireDiacritics === true ? { requireDiacritics: true } : {}),
      };
    case 'ORDERING':
      return { ...base, items: q.items.map((i) => ({ itemId: i.itemId, text: i.text })) };
    case 'MATCHING':
      return {
        ...base,
        leftItems: q.leftItems.map((i) => ({ itemId: i.itemId, text: i.text })),
        rightItems: q.rightItems.map((i) => ({ itemId: i.itemId, text: i.text })),
      };
    case 'TEXTURE_CLICK':
      return {
        ...base,
        textureId: q.model.textureId,
        model: {
          modelId: q.model.modelId,
          version: q.model.version,
          fileId: q.model.fileId,
          textures: q.model.textures.map((t) => ({
            textureId: t.textureId,
            textureFileId: t.textureFileId,
            isPrimary: t.isPrimary === true,
          })),
        },
        letters: q.letters.map((l) => ({ letter: l.letter, color: l.color })),
      };
  }
}

export interface AttemptTiming {
  readonly startedAt: string;
  readonly deadline: string | null;
  readonly serverNow: string;
  readonly remainingSeconds: number | null;
}

export function timingOf(doc: Pick<AttemptDocument, 'startedAt' | 'deadline' | 'state'>, now: Date): AttemptTiming {
  return {
    startedAt: doc.startedAt.toISOString(),
    deadline: doc.deadline?.toISOString() ?? null,
    serverNow: now.toISOString(),
    // A closed attempt has no time left, whatever the clock says.
    remainingSeconds:
      doc.state === 'in-progress' ? remainingSeconds(doc.deadline, now) : doc.deadline === null ? null : 0,
  };
}

export function toSummary(doc: AttemptDocument, now: Date) {
  return {
    ...timingOf(doc, now),
    attemptId: doc._id,
    quizId: doc.quizId,
    number: doc.number,
    state: doc.state,
    questionCount: doc.snapshot.questions.length,
    // ASM-052 (#250): a cleared answer stays stored (it keeps its clientSeq) but is not an answer
    answeredCount: doc.snapshot.questions.filter(
      (q) => Object.hasOwn(doc.answers, q.questionId) && !isEmptyAnswer(doc.answers[q.questionId]!.answer),
    ).length,
    resultId: doc.resultId,
    passPercent: passPercentOf(doc.passPercent),
  };
}

/** listMyAttempts row (ASM-065): the summary plus the quiz name of the snapshot; no assignment, no answers. */
export function toMyAttempt(doc: AttemptDocument, now: Date) {
  return { ...toSummary(doc, now), quizName: doc.quizName };
}

/** Saved answers in question order, as the contract's SavedAnswer (a checked copy was stored, re-copied here). */
export function savedAnswersOf(doc: AttemptDocument): { questionId: string; savedSeq: number; answer: Answer }[] {
  return doc.snapshot.questions.flatMap((q) => {
    if (!Object.hasOwn(doc.answers, q.questionId)) return [];
    const saved = doc.answers[q.questionId]!;
    return [{ questionId: q.questionId, savedSeq: saved.seq, answer: copyAnswer(saved.answer) }];
  });
}

export function copyAnswer(a: Answer): Answer {
  switch (a.type) {
    case 'SINGLE_CHOICE':
      return { type: a.type, itemId: a.itemId };
    case 'MULTIPLE_CHOICE':
      return { type: a.type, itemIds: [...a.itemIds] };
    case 'ORDERING':
      return { type: a.type, order: [...a.order] };
    case 'MATCHING':
      return { type: a.type, matches: Object.fromEntries(Object.entries(a.matches)) };
    case 'TEXTURE_CLICK':
      return { type: a.type, letter: a.letter };
    case 'OPEN_TEXT':
      return { type: a.type, text: a.text };
  }
}

export function toAttemptView(
  doc: AttemptDocument,
  questions: readonly StudentQuestion[],
  attemptsUsed: number,
  now: Date,
) {
  return {
    ...toSummary(doc, now),
    quizName: doc.quizName,
    timeLimit: doc.timeLimit,
    maxAttempts: doc.maxAttempts,
    attemptsUsed,
    questions: questions.map(contractQuestion),
    savedAnswers: savedAnswersOf(doc),
  };
}

export function toQuickResult(doc: ResultDocument, userName: string | null | undefined) {
  return {
    id: doc._id,
    name: doc.name,
    created: doc.created.toISOString(),
    quizId: doc.quizId,
    attemptId: doc.attemptId,
    attemptNumber: doc.attemptNumber,
    userId: doc.userId,
    ...(userName === undefined ? {} : { userName }),
    chapterId: doc.chapterId,
    chapterName: doc.chapterName,
    completion: doc.completion,
    maxScore: doc.maxScore,
    totalScore: doc.totalScore,
    percentage: doc.percentage,
    passPercent: passPercentOf(doc.passPercent),
    missedDueAt: doc.missedDueAt?.toISOString() ?? null,
  };
}

/** QuizResult. `reveal` = R47 decided by the matrix (result.read-correct-answers); the only serializer of items. */
export function toResult(doc: ResultDocument, userName: string | null | undefined, reveal: boolean) {
  const view = resultView(
    { items: doc.items, totalScore: doc.totalScore, maxScore: doc.maxScore, percentage: doc.percentage },
    { revealKey: reveal === true },
  );
  return {
    ...toQuickResult(doc, userName),
    showsCorrectAnswers: reveal === true,
    items: view.items.map((i) => ({
      questionId: i.questionId,
      outcome: i.outcome,
      points: i.points,
      maxPoints: i.maxPoints,
      question: contractQuestion(i.question),
      answer: i.answer,
      ...(i.answerAreaName === undefined ? {} : { answerAreaName: i.answerAreaName }),
      ...(i.correctAnswer === undefined ? {} : { correctAnswer: i.correctAnswer }),
    })),
  };
}
