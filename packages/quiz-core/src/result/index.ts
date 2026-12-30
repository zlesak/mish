// resultView (R47, ASM-044): the only way a graded result leaves the server. Built from a whitelist of fields, so a
// stored result with more in it (keySnapshot, internal fields) serializes nothing else; `correctAnswer` only with
// `revealKey` (the module decides: attempt closed and showCorrectAnswers on, or the quiz owner / an admin reads). The
// name of a correct area is a part of `correctAnswer`, so it has no condition of its own. The name of the area the
// student chose is their own answer (`answerAreaName`, ASM-071): sent with or without the key, for no other area.
import { copyStudentQuestion } from '../attempt/student.js';
import type { StudentQuestion } from '../attempt/types.js';
import type { Answer, CorrectAnswer } from '../types/index.js';
import type { GradedArea, GradedItem, GradeResult, Outcome } from '../grading/grade.js';
import { withoutInvisible } from '../shared/text.js';

export interface ResultItemView {
  readonly questionId: string;
  readonly outcome: Outcome;
  readonly points: number;
  readonly maxPoints: number;
  readonly question: StudentQuestion;
  readonly answer: Answer | null;
  /** Texture questions only: the name of the chosen area, when there is one a reader could see (ASM-071). */
  readonly answerAreaName?: string;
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

/**
 * A stored area's name, only one a reader could see; never its id. It is the name of the attempt's own model version,
 * kept with the graded item (MOD-033).
 */
function visibleName(area: GradedArea | null | undefined): string | undefined {
  const name: unknown = area?.name;
  return typeof name === 'string' && withoutInvisible(name).trim() !== '' ? name : undefined;
}

/** The key in the student's terms (only with revealKey). A texture key also names its area (ASM-071). */
function copyCorrect({ correctAnswer: a, textureAreas }: GradedItem): CorrectAnswer {
  if (a.type === 'TEXTURE_CLICK') {
    const name = visibleName(textureAreas?.correct);
    return { type: a.type, letter: a.letter, ...(name === undefined ? {} : { areaName: name }) };
  }
  if (a.type === 'OPEN_TEXT')
    return { type: a.type, acceptableAnswers: [...a.acceptableAnswers], exactMatch: a.exactMatch };
  return copyAnswer(a) as CorrectAnswer; // same shapes for the other types
}

/** The chosen area's name, only with a texture answer; without one the letter stays alone. */
function answerName({ answer, textureAreas }: GradedItem): { answerAreaName?: string } {
  const name = answer?.type === 'TEXTURE_CLICK' ? visibleName(textureAreas?.chosen) : undefined;
  return name === undefined ? {} : { answerAreaName: name };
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
      ...answerName(i),
      ...(opts.revealKey === true ? { correctAnswer: copyCorrect(i) } : {}),
    })),
    totalScore: result.totalScore,
    maxScore: result.maxScore,
    percentage: result.percentage,
  };
}
