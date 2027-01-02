// A trial of a quiz (QZ-080, QZ-081, ASM-090…092): the questions as a student gets them and their score, built from the
// quiz as it is stored now and kept nowhere. This file has no database, queue or event publisher on purpose.
//
// The client keeps what it was shown (the orders of the items, the letters with their colours) and sends it back with
// the answers; the server only accepts a presentation that fits the quiz it builds again, so nothing of it is trusted
// beyond which of the student's own marks stands where.
import { z } from 'zod';
import {
  checkAnswer,
  createAttemptPlan,
  letterName,
  MAX_AREAS,
  snapshotForAttempt,
  toStudentQuestions,
  type AttemptPlan,
  type AttemptSnapshot,
  type QuestionPlan,
  type Rng,
} from '@mish/quiz-core/attempt';
import { grade, resultView, type SubmittedAnswer } from '@mish/quiz-core/grading';
import { isValidId, passPercentOf, validateQuiz } from '@mish/quiz-core';
import { err, ok, type AppError } from '@mish/service-kit';
import { contractQuestion, idSchema } from './attempt';
import type { QuizForAttempt } from './ports';

export const trialStartSchema = z.object({ quizId: idSchema });

const shownSchema = z.object({
  questionId: z.string().max(64),
  order: z.array(z.string().max(64)).max(100).optional(),
  /** The colours of the letters, A first, one after another: short, so the largest trial fits the body limit. */
  colors: z
    .string()
    .max(7 * MAX_AREAS)
    .optional(),
});
export const trialScoreSchema = z.object({
  quizId: idSchema,
  quizVersion: z.number().int(),
  presentation: z.array(shownSchema).max(100),
  answers: z.array(z.object({ questionId: z.string().max(64), answer: z.unknown() })).max(100),
});
export type TrialScore = z.infer<typeof trialScoreSchema>;

/** QZ-081: the questions that can be asked now, and the numbers (in the quiz) of those that cannot. */
function playable(quiz: QuizForAttempt): { snapshot: AttemptSnapshot; leftOut: number[] } {
  const leftOut: number[] = [];
  const questions = quiz.quiz.questions.filter((question, index) => {
    const alone = { ...quiz.quiz, questions: [question] };
    const complete = !validateQuiz(alone).some((f) => f.pointer.startsWith('/questions/0'));
    if (complete && snapshotForAttempt(alone, quiz.models).ok) return true;
    leftOut.push(index + 1);
    return false;
  });
  const built = snapshotForAttempt({ ...quiz.quiz, questions }, quiz.models);
  if (!built.ok) throw new Error('questions that fit one by one do not fit together');
  return { snapshot: built.snapshot, leftOut };
}

/** ASM-091: the owner and an admin (`reveal`) are always scored, anyone else only where the quiz shows its answers. */
const isScored = (quiz: QuizForAttempt, reveal: boolean) => reveal || quiz.quiz.showCorrectAnswers;

/** QZ-080, QZ-043: a published quiz that a real start would refuse now (`QUIZ_NEEDS_REPAIR`, R43). */
const cannotStart = (quiz: QuizForAttempt) =>
  quiz.state === 'published' && (quiz.issues.length > 0 || !snapshotForAttempt(quiz.quiz, quiz.models).ok);

export function startTrial(quiz: QuizForAttempt, rng: Rng, reveal: boolean) {
  const broken = cannotStart(quiz);
  // Anyone without the key is answered as by a real start; the owner may go on and is told (`startable`).
  if (broken && !reveal) return err<AppError>({ code: 'QUIZ_NEEDS_REPAIR' });
  const { snapshot, leftOut } = playable(quiz);
  return ok({
    quizId: quiz.quizId,
    quizVersion: quiz.version,
    quizName: quiz.name,
    chapterId: quiz.chapterId,
    chapterName: quiz.chapterName,
    timeLimit: quiz.quiz.timeLimit,
    passPercent: passPercentOf(quiz.quiz.passPercent),
    scored: isScored(quiz, reveal),
    startable: !broken,
    questions: toStudentQuestions(snapshot, createAttemptPlan(snapshot, rng)).map(contractQuestion),
    leftOut,
  });
}

/** The plan the page was shown, if it still fits the questions; `null` = the quiz or a model changed (ASM-092). */
function shownPlan(snapshot: AttemptSnapshot, shown: TrialScore['presentation']): AttemptPlan | null {
  if (shown.length !== snapshot.questions.length) return null;
  const plans: QuestionPlan[] = [];
  for (const [index, q] of snapshot.questions.entries()) {
    const entry = shown[index]!;
    if (entry.questionId !== q.questionId) return null;
    if (q.type !== 'TEXTURE_CLICK') {
      plans.push({ questionId: q.questionId, ...(entry.order ? { order: entry.order } : {}) });
      continue;
    }
    const areaOf = new Map(q.areas.map((area) => [area.color, area.areaId]));
    const colors = entry.colors?.match(/#[^#]*/g) ?? [];
    const letters = colors.map((color, i) => ({ letter: letterName(i), color, areaId: areaOf.get(color) ?? '' }));
    const plan = { questionId: q.questionId, letters };
    // A lettering that does not cover the areas is replaced by another one: then it is not what the page showed.
    const [kept] = toStudentQuestions({ ...snapshot, questions: [q] }, { questions: [plan] });
    if (kept?.type !== 'TEXTURE_CLICK' || kept.letters.map((l) => l.color).join('') !== entry.colors) return null;
    plans.push(plan);
  }
  return { questions: plans };
}

/**
 * ASM-090, ASM-091: the score and the questions of the result, with the right answers. `reveal` = the caller may read
 * the key of this quiz (`quiz.read-answer-key`); anyone else is scored only where the quiz shows them to students, and
 * the refusal comes before anything of the answers is looked at.
 */
export function scoreTrial(quiz: QuizForAttempt, body: TrialScore, reveal: boolean) {
  if (!reveal && cannotStart(quiz)) return err<AppError>({ code: 'QUIZ_NEEDS_REPAIR' });
  if (!isScored(quiz, reveal)) return err<AppError>({ code: 'NOT_PERMITTED' });
  const { snapshot } = playable(quiz);
  const plan = body.quizVersion === quiz.version ? shownPlan(snapshot, body.presentation) : null;
  if (plan === null) return err<AppError>({ code: 'VERSION_CONFLICT', params: { currentVersion: quiz.version } });
  const answers: SubmittedAnswer[] = [];
  const seen = new Set<string>();
  for (const [i, a] of body.answers.entries()) {
    const check =
      isValidId(a.questionId) && !seen.has(a.questionId) ? checkAnswer(snapshot, plan, a.questionId, a.answer) : null;
    if (!check?.ok) {
      return err<AppError>({
        code: 'ANSWER_INVALID',
        errors: [{ pointer: `/answers/${i}`, code: seen.has(a.questionId) ? 'QUESTION_DUPLICATE' : 'ANSWER_INVALID' }],
      });
    }
    seen.add(a.questionId);
    answers.push({ questionId: a.questionId, answer: check.answer });
  }
  const view = resultView(grade(snapshot, plan, answers), { revealKey: true });
  return ok({
    totalScore: view.totalScore,
    maxScore: view.maxScore,
    percentage: view.percentage,
    passPercent: passPercentOf(quiz.quiz.passPercent),
    studentsSeeAnswers: quiz.quiz.showCorrectAnswers,
    items: view.items.map((i) => ({ ...i, question: contractQuestion(i.question) })),
  });
}
