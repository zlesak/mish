// The type-level lines here are checked by `typecheck` (tsc), the rest by vitest.
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { StudentQuestion } from '../../src/attempt/types.js';
import {
  isQuestionType,
  QUESTION_TYPES,
  type Answer,
  type CorrectAnswer,
  type NormalizedQuiz,
  type Question,
  type QuestionType,
  type Quiz,
} from '../../src/types/index.js';

describe('question types', () => {
  it('isQuestionType knows exactly the listed types', () => {
    for (const type of QUESTION_TYPES) expect(isQuestionType(type)).toBe(true);
    for (const other of ['ESSAY', 'single_choice', 'constructor', '', null, undefined, 0, ['ORDERING']])
      expect(isQuestionType(other)).toBe(false);
  });

  it('every union by type has the listed types, no more and no fewer', () => {
    expectTypeOf<Question['type']>().toEqualTypeOf<QuestionType>();
    expectTypeOf<Answer['type']>().toEqualTypeOf<QuestionType>();
    expectTypeOf<CorrectAnswer['type']>().toEqualTypeOf<QuestionType>();
    expectTypeOf<StudentQuestion['type']>().toEqualTypeOf<QuestionType>();
  });

  it('a normalized quiz is not a Quiz before it is validated', () => {
    expectTypeOf<NormalizedQuiz>().not.toExtend<Quiz>();
    expectTypeOf<Quiz>().toExtend<NormalizedQuiz>();
  });
});
