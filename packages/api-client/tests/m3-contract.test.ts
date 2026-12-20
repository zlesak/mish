// What wave 2 of M3 builds on (ADR 0006): the generated client must carry the quiz and result filters (#91, R46), the
// attempt shapes with server time (R44, R48), the result item with outcome and an optional key (R45, R47), exactMatch
// as a required boolean (R40) and the new error codes. Removing one from docs/api breaks this file at typecheck once
// the client is regenerated, and check:generated fails until it is.
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ListQuizzesParams, OpenTextAnswerKey, Quiz } from '../src/generated/quizzes';
import {
  ProblemCode,
  QuizResultItemOutcome,
  type Attempt,
  type CorrectAnswer,
  type ListQuizResultsParams,
  type SavedAnswer,
  type SingleChoiceAnswer,
  type TextureClickAnswer,
  type QuizResultItem,
} from '../src/generated/assessment';
import { ListQuizzesQueryParams } from '../src/generated/quizzes.zod';
import { ListQuizResultsQueryParams, SaveAttemptAnswerBody } from '../src/generated/assessment.zod';

describe('M3 list filters (#91, R46)', () => {
  it('listQuizzes: Stav, Autor, Kapitola, datum, Moje / Moje koncepty, název', () => {
    expect(Object.keys(ListQuizzesQueryParams.shape)).toEqual(
      expect.arrayContaining(['state', 'ownerId', 'creatorName', 'chapterId', 'createdFrom', 'searchText', 'sortBy']),
    );
    expectTypeOf<ListQuizzesParams>().toHaveProperty('chapterId');
  });

  it('listQuizResults: kvíz, kapitola, student, datum, poslední výsledek, řazení podle skóre', () => {
    expect(Object.keys(ListQuizResultsQueryParams.shape)).toEqual(
      expect.arrayContaining(['quizId', 'chapterId', 'userId', 'createdFrom', 'latestPerQuiz', 'sortBy']),
    );
    expectTypeOf<ListQuizResultsParams>().toHaveProperty('latestPerQuiz');
  });
});

describe('M3 shapes', () => {
  it('R40: exactMatch is a required boolean, no implicit meaning', () => {
    expectTypeOf<OpenTextAnswerKey['exactMatch']>().toEqualTypeOf<boolean>();
  });

  it('R41/R43: the teacher detail carries the findings against current models', () => {
    expectTypeOf<Quiz>().toHaveProperty('issues');
  });

  it('R44/R48: an attempt carries server time and the saved answers', () => {
    expectTypeOf<Attempt>().toHaveProperty('serverNow');
    expectTypeOf<Attempt>().toHaveProperty('remainingSeconds');
    expectTypeOf<Attempt>().toHaveProperty('savedAnswers');
    expect(Object.keys(SaveAttemptAnswerBody.shape)).toEqual(['clientSeq', 'answer']);
  });

  it('R48 (DEVCR MAJOR-2): saved answers carry savedSeq, the client continues from it', () => {
    expectTypeOf<SavedAnswer['savedSeq']>().toEqualTypeOf<number>();
  });

  it('MAJOR-4: no null answer (no selection = no answer), the correct answer in the student terms', () => {
    expectTypeOf<SingleChoiceAnswer['itemId']>().toEqualTypeOf<string>();
    expectTypeOf<TextureClickAnswer['letter']>().toEqualTypeOf<string>();
    expectTypeOf<Extract<CorrectAnswer, { type: 'TEXTURE_CLICK' }>>().toHaveProperty('letter');
    expectTypeOf<Required<QuizResultItem>['correctAnswer']>().toEqualTypeOf<CorrectAnswer>();
  });

  it('R45/R47: a result item has outcome incl. unanswered and the key only optionally', () => {
    expect(Object.values(QuizResultItemOutcome)).toEqual(['correct', 'incorrect', 'unanswered']);
    expectTypeOf<QuizResultItem>().toHaveProperty('correctAnswer');
    // Optional: absent unless R47 allows it.
    expectTypeOf<Pick<QuizResultItem, 'correctAnswer'>>().toEqualTypeOf<{
      correctAnswer?: QuizResultItem['correctAnswer'];
    }>();
  });

  it('knows the M3 problem codes and has dropped the old attempt codes', () => {
    const codes: string[] = Object.values(ProblemCode);
    expect(codes).toEqual(
      expect.arrayContaining([
        'ATTEMPT_CLOSED',
        'ATTEMPT_LIMIT_REACHED',
        'QUIZ_NEEDS_REPAIR',
        'ANSWER_INVALID',
        'AREA_NOT_FOUND',
      ]),
    );
    expect(codes).not.toContain('ATTEMPT_EXPIRED');
  });
});
