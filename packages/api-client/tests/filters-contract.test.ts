// Multi-value listing filters (SRC-021, zlesak/mish#253): the filter bar sends several authors, models, chapters,
// quizzes or students as a repeated parameter. One value stays valid (old callers pass a string), an array is written
// as `key=a&key=b`, and the zod schemas refuse more than 20 values like the API does.
import { describe, expect, expectTypeOf, it } from 'vitest';
import { getListChaptersUrl, type ListChaptersParams } from '../src/generated/chapters';
import { ListChaptersQueryParams } from '../src/generated/chapters.zod';
import { getListModelsUrl } from '../src/generated/models';
import { getListQuizzesUrl } from '../src/generated/quizzes';
import { getListQuizResultsUrl } from '../src/generated/assessment';
import { ListQuizResultsQueryParams } from '../src/generated/assessment.zod';

describe('SRC-021 repeated filter parameters', () => {
  it('SRC-021: a single value keeps its old type and URL; an array becomes a repeated parameter', () => {
    expectTypeOf<'alice'>().toExtend<NonNullable<ListChaptersParams['creatorId']>>();
    expectTypeOf<string[]>().toExtend<NonNullable<ListChaptersParams['creatorId']>>();
    expect(getListChaptersUrl({ creatorId: 'alice' })).toBe('/api/chapters?creatorId=alice');
    expect(getListChaptersUrl({ creatorId: ['alice', 'dana'], modelId: ['m1', 'm2'] })).toBe(
      '/api/chapters?creatorId=alice&creatorId=dana&modelId=m1&modelId=m2',
    );
    expect(getListModelsUrl({ creatorId: ['a', 'b'] })).toBe('/api/models?creatorId=a&creatorId=b');
    expect(getListQuizzesUrl({ chapterId: ['c1', 'c2'], creatorId: ['a'] })).toBe(
      '/api/quizzes?chapterId=c1&chapterId=c2&creatorId=a',
    );
    expect(getListQuizResultsUrl({ quizId: ['q1', 'q2'], chapterId: ['c1'], userId: ['u1', 'u2'] })).toBe(
      '/api/results?quizId=q1&quizId=q2&chapterId=c1&userId=u1&userId=u2',
    );
  });

  it('SRC-021: at most 20 values per filter in the client schemas too', () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `id${i}`);
    expect(ListChaptersQueryParams.safeParse({ modelId: ids(20) }).success).toBe(true);
    expect(ListChaptersQueryParams.safeParse({ modelId: ids(21) }).success).toBe(false);
    expect(ListQuizResultsQueryParams.safeParse({ userId: ids(21) }).success).toBe(false);
  });
});
