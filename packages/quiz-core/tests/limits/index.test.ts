import { describe, expect, it } from 'vitest';
import { ID_PATTERN, QUIZ_LIMITS } from '../../src/limits/index.js';

describe('R42 limits', () => {
  it('R42: the limits are the approved values', () => {
    expect(QUIZ_LIMITS).toMatchObject({
      nameMax: 200,
      descriptionMax: 2000,
      timeLimitMax: 600,
      maxAttemptsMax: 20,
      questionsMax: 100,
      questionTextMax: 2000,
      pointsMax: 100,
      itemsMin: 2,
      itemsMax: 20,
      itemTextMax: 500,
      acceptableAnswersMax: 20,
      acceptableAnswerMax: 200,
      answerTextMax: 1000,
      quizBodyBytes: 1048576,
      answerBodyBytes: 16384,
    });
  });
  it('R41: ids are opaque tokens without Mongo path characters', () => {
    expect(ID_PATTERN.test('Ab_9-x')).toBe(true);
    for (const bad of ['', 'a.b', '$set', 'a/b', 'x'.repeat(65), 'č']) expect(ID_PATTERN.test(bad)).toBe(false);
  });
});
