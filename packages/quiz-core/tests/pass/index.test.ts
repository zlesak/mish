// #1021: the pass limit of a quiz – one rule of "passed" and of the verbal grade, on points, never on a rounded percent.
import { describe, expect, it } from 'vitest';
import {
  gradeOf,
  isPassed,
  normalizeQuiz,
  PASS_PERCENT_DEFAULT,
  passPercentOf,
  passPoints,
  validateQuiz,
  type QuizInput,
} from '../../src/index.js';

const score = (totalScore: number, maxScore: number) => ({ totalScore, maxScore });

describe('isPassed', () => {
  it('passes on the limit and fails one point below it', () => {
    expect(isPassed(score(80, 100), 80)).toBe(true);
    expect(isPassed(score(79, 100), 80)).toBe(false);
  });

  it('compares exactly where the percentage is a float a hair below the limit', () => {
    // 29 / 50 * 100 = 57.99999999999999
    expect((29 / 50) * 100).toBeLessThan(58);
    expect(isPassed(score(29, 50), 58)).toBe(true);
    expect(isPassed(score(28, 50), 58)).toBe(false);
  });

  it('handles points that do not divide well', () => {
    expect(isPassed(score(2, 3), 67)).toBe(false);
    expect(isPassed(score(2, 3), 66)).toBe(true);
    // 59.6 %
    expect(isPassed(score(149, 250), 60)).toBe(false);
    expect(isPassed(score(5999, 10_000), 60)).toBe(false);
  });

  it('takes 60 % without a stored value, and never passes a quiz without points', () => {
    expect(PASS_PERCENT_DEFAULT).toBe(60);
    expect([passPercentOf(undefined), passPercentOf(null), passPercentOf(95)]).toEqual([60, 60, 95]);
    expect(isPassed(score(6, 10), undefined)).toBe(true);
    expect(isPassed(score(5, 10), undefined)).toBe(false);
    expect(isPassed(score(0, 0), 1)).toBe(false);
  });
});

describe('gradeOf', () => {
  it('keeps the two bands above the limit', () => {
    expect(gradeOf(score(82, 100), 80)).toBe('good');
    expect(gradeOf(score(92, 100), 80)).toBe('excellent');
    expect(gradeOf(score(80, 100), 80)).toBe('good');
    expect(gradeOf(score(61, 100), undefined)).toBe('passed');
    expect(gradeOf(score(30, 100), 20)).toBe('passed');
  });

  it('takes each band from its exact bound', () => {
    expect(gradeOf(score(9000, 10_000), 60)).toBe('excellent');
    expect(gradeOf(score(8999, 10_000), 60)).toBe('good');
    expect(gradeOf(score(7500, 10_000), 60)).toBe('good');
    expect(gradeOf(score(7499, 10_000), 60)).toBe('passed');
  });

  it('is failed below the limit, however high', () => {
    expect(gradeOf(score(92, 100), 95)).toBe('failed');
    expect(gradeOf(score(99, 100), 100)).toBe('failed');
    expect(gradeOf(score(100, 100), 100)).toBe('excellent');
  });
});

describe('passPoints', () => {
  it('is the fewest points that pass', () => {
    expect(passPoints(10, 60)).toBe(6);
    expect(passPoints(7, 60)).toBe(5);
    expect(passPoints(50, 58)).toBe(29);
    for (const max of [1, 3, 7, 13, 99, 10_000]) {
      for (const limit of [1, 33, 58, 60, 99, 100]) {
        const points = passPoints(max, limit);
        expect(isPassed(score(points, max), limit)).toBe(true);
        expect(isPassed(score(points - 1, max), limit)).toBe(false);
      }
    }
  });
});

describe('passPercent of a quiz', () => {
  const body = (passPercent?: unknown) =>
    ({
      name: 'n',
      description: 'd',
      chapterId: null,
      timeLimit: 0,
      maxAttempts: null,
      showCorrectAnswers: false,
      questions: [],
      ...(passPercent === undefined ? {} : { passPercent }),
    }) as unknown as QuizInput;
  const normalized = (input: QuizInput, previous?: number) =>
    normalizeQuiz(input, {
      makeId: () => 'i',
      ...(previous === undefined ? {} : { previous: { passPercent: previous, questions: [] } as never }),
    });
  const codes = (passPercent: unknown) =>
    validateQuiz(normalized(body(passPercent))).filter((f) => f.pointer === '/passPercent');

  it('is 60 when a new quiz says none, and stays when an update says none', () => {
    expect(passPercentOf(normalized(body()).passPercent as number | undefined)).toBe(60);
    expect(normalized(body(), 80).passPercent).toBe(80);
    expect(normalized(body(70), 80).passPercent).toBe(70);
  });

  it('is a whole number from 1 to 100', () => {
    for (const good of [1, 60, 100]) expect(codes(good)).toEqual([]);
    for (const bad of [0, 101, 59.5, -1, Number.NaN, '60'])
      expect(codes(bad)).toEqual([
        { pointer: '/passPercent', code: 'QUIZ_PASS_PERCENT_INVALID', params: { min: 1, max: 100 } },
      ]);
  });
});
