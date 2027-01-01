// Missed areas and recommendations of "Moje studium" (AN-031, #316) as plain functions, no database.
import { describe, expect, it } from 'vitest';
import type { LearningArea, WeakSpot } from '../../../src/modules/analytics/me';
import { MAX_RECOMMENDATIONS, missedAreas, recommend } from '../../../src/modules/analytics/recommendations';

const revealed = [{ questionId: 'q1', modelId: 'm', textureId: 't' }];
const missed = [{ modelId: 'm', textureId: 't', areaId: 'a1' }];

describe('missedAreas', () => {
  it.each([
    ['a wrong answer', { id: 'q1', o: 'incorrect', key: ['a1'] }, missed],
    ['an unanswered question', { id: 'q1', o: 'unanswered', key: ['a1'] }, missed],
    ['a correct answer', { id: 'q1', o: 'correct', key: ['a1'] }, []],
    ['a question whose answers may not be seen', { id: 'q2', o: 'incorrect', key: ['a1'] }, []],
    ['no key', { id: 'q1', o: 'incorrect' }, []],
    ['a key that is no area id', { id: 'q1', o: 'incorrect', key: ['a b'] }, []],
  ])('%s', (_name, answer, expected) => {
    expect(missedAreas([answer], revealed)).toEqual(expected);
  });
});

const area = (areaName: string, modelId = 'm'): LearningArea => ({ modelId, modelName: 'Model', areaName });
const spot = (quizId: string, chapter?: string, areas?: LearningArea[]): WeakSpot => ({
  quizId,
  quizName: quizId,
  percentage: 10,
  passPercent: 60,
  ...(chapter === undefined ? {} : { chapterId: chapter, chapterName: chapter }),
  ...(areas === undefined ? {} : { areas }),
});
/** A recommendation in short: the quiz and what it recommends. */
const tips = (spots: WeakSpot[]) =>
  recommend(spots).map((r) => `${r.quizId} ${r.kind === 'chapter' ? r.chapterId : r.area.areaName}`);

describe('recommend', () => {
  it.each([
    ['nothing weak', [], []],
    ['neither chapter nor area', [spot('q1')], []],
    ['the chapter before the areas', [spot('q1', 'c', [area('A')])], ['q1 c', 'q1 A']],
    ['a chapter once, for its weakest quiz', [spot('q1', 'c'), spot('q2', 'c')], ['q1 c']],
    ['two areas a quiz', [spot('q1', undefined, [area('A'), area('B'), area('C')])], ['q1 A', 'q1 B']],
    [
      'the cap counts after the areas already recommended',
      [spot('q1', undefined, [area('A')]), spot('q2', undefined, [area('A'), area('B'), area('C')])],
      ['q1 A', 'q2 B', 'q2 C'],
    ],
    [
      'the same area name of another model is another area',
      [spot('q1', undefined, [area('A')]), spot('q2', undefined, [area('A', 'n')])],
      ['q1 A', 'q2 A'],
    ],
  ])('%s', (_name, spots, expected) => {
    expect(tips(spots)).toEqual(expected);
  });

  it('gives at most MAX_RECOMMENDATIONS', () => {
    const spots = Array.from({ length: MAX_RECOMMENDATIONS + 1 }, (_, i) => spot(`q${i}`, `c${i}`));
    expect(recommend(spots)).toHaveLength(MAX_RECOMMENDATIONS);
  });
});
