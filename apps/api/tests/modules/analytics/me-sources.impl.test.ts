import { describe, expect, it } from 'vitest';
import type { Principal } from '@mish/service-kit';
import type { AssessmentPublicApi } from '../../../src/modules/assessment';
import type { ChaptersPublicApi, ReadingSummarySource } from '../../../src/modules/chapters';
import type { ModelAreaNames, ModelsPublicApi } from '../../../src/modules/models';
import type { QuizzesPublicApi } from '../../../src/modules/quizzes';
import { StudentAnalyticsSourcesImpl } from '../../../src/modules/analytics/me-sources.impl';

// How "Moje studium" composes the other modules' ports (AN-6): every question about the caller carries the caller's own
// principal, the reveal decision of `assessment` is passed on as it is, nothing is added to it.

const bart: Principal = { sub: 'bart', roles: new Set(['student']) };

describe('StudentAnalyticsSourcesImpl', () => {
  const seen: { api: string; principal: Principal }[] = [];
  const revealed = new Map([['qz1', [{ questionId: 'q6', modelId: 'm1', textureId: 't1' }]]]);
  const impl = new StudentAnalyticsSourcesImpl(
    {
      readingCounts: async (p: Principal) => {
        seen.push({ api: 'reading', principal: p });
        return { inProgress: 2, completed: 1 };
      },
    } as unknown as ReadingSummarySource,
    {
      getQuizSettings: async (ids: readonly string[]) =>
        new Map(
          ids.flatMap((id) =>
            id === 'qz1'
              ? [
                  [
                    id,
                    { name: 'Kvíz', chapterId: 'c1', ownerId: 'alice', showCorrectAnswers: true, state: 'published' },
                  ],
                ]
              : [],
          ),
        ),
    } as unknown as QuizzesPublicApi,
    {
      filterReadable: async (p: Principal, ids: readonly string[]) => {
        seen.push({ api: 'readable', principal: p });
        return ids.filter((id) => id === 'c1');
      },
      getChapterNames: async (ids: readonly string[]) => new Map(ids.map((id) => [id, `Kapitola ${id}`])),
    } as unknown as ChaptersPublicApi,
    {
      revealedTextureQuestions: async (p: Principal, picks: readonly { quizId: string }[]) => {
        seen.push({ api: 'revealed', principal: p });
        return new Map([...revealed].filter(([quizId]) => picks.some((x) => x.quizId === quizId)));
      },
    } as unknown as AssessmentPublicApi,
    { getAreaNames: async () => new Map([['area-lalok', 'Lalok']]) } as unknown as ModelAreaNames,
    {
      getPictureIds: async () => new Map(),
      getModelNames: async (ids: readonly string[]) => new Map(ids.map((id) => [id, `Model ${id}`])),
    } as unknown as ModelsPublicApi,
  );

  it("the caller's own principal reaches the reading counts, the chapter access and the reveal, nothing else does", async () => {
    expect(await impl.readingCounts(bart)).toEqual({ inProgress: 2, completed: 1 });
    expect([...(await impl.readableChapters(bart, ['c1', 'c2']))]).toEqual([['c1', 'Kapitola c1']]);
    expect([...(await impl.revealedTextureQuestions(bart, [{ quizId: 'qz1', attempt: 1 }]))]).toEqual([...revealed]);
    expect(seen.map((s) => [s.api, s.principal.sub])).toEqual([
      ['reading', 'bart'],
      ['readable', 'bart'],
      ['revealed', 'bart'],
    ]);
  });

  it('a quiz is its name and current chapter only (no key, no owner); a deleted quiz is absent', async () => {
    expect([...(await impl.quizzes(['qz1', 'gone']))]).toEqual([['qz1', { name: 'Kvíz', chapterId: 'c1' }]]);
  });

  it('no readable chapter is not asked for names; area and model names pass through', async () => {
    expect((await impl.readableChapters(bart, ['c2'])).size).toBe(0);
    expect(await impl.areaNames('m1', 't1')).toEqual(new Map([['area-lalok', 'Lalok']]));
    expect([...(await impl.modelNames(['m1']))]).toEqual([['m1', 'Model m1']]);
  });
});
