// resultView (R47, ASM-044): the only way a graded result leaves the server. Built from a whitelist of fields, so a
// stored result with more in it (keySnapshot, internal fields) serializes nothing else; `correctAnswer` only with
// `revealKey` (the module decides: attempt closed and showCorrectAnswers on, or the quiz owner / an admin reads).
import { copyStudentQuestion } from '../attempt/student.js';
import type { StudentQuestion } from '../attempt/types.js';
import type { Answer, CorrectAnswer } from '../types/index.js';
import type { GradeResult, Outcome } from '../grading/grade.js';

export interface ResultItemView {
  readonly questionId: string;
  readonly outcome: Outcome;
  readonly points: number;
  readonly maxPoints: number;
  readonly question: StudentQuestion;
  readonly answer: Answer | null;
  readonly correctAnswer?: CorrectAnswer;
}
export interface ResultView {
  readonly items: readonly ResultItemView[];
  readonly totalScore: number;
  readonly maxScore: number;
  readonly percentage: number;
}

/** A student's answer by its own shape: an open answer copies only `text`, so it can never serialize as a key. */
function copyAnswer(a: Answer): Answer {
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

/** The key in the student's terms (only with revealKey). */
function copyCorrect(a: CorrectAnswer): CorrectAnswer {
  if (a.type === 'OPEN_TEXT')
    return { type: a.type, acceptableAnswers: [...a.acceptableAnswers], exactMatch: a.exactMatch };
  return copyAnswer(a) as CorrectAnswer; // same shapes for the other types
}

export function resultView(result: GradeResult, opts: { readonly revealKey: boolean }): ResultView {
  return {
    items: result.items.map((i) => ({
      questionId: i.questionId,
      outcome: i.outcome,
      points: i.points,
      maxPoints: i.maxPoints,
      question: copyStudentQuestion(i.question),
      answer: i.answer === null ? null : copyAnswer(i.answer),
      ...(opts.revealKey === true ? { correctAnswer: copyCorrect(i.correctAnswer) } : {}),
    })),
    totalScore: result.totalScore,
    maxScore: result.maxScore,
    percentage: result.percentage,
  };
}
