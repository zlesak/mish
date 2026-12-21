import { describe, expect, it } from 'vitest';
import type { AssessmentPublicApi } from '../../../src/modules/assessment';
import type { ChapterOutlineSource } from '../../../src/modules/chapters';
import type { ModelAreaNames, ModelOwnerSource, ModelQuizQuestions } from '../../../src/modules/models';
import type { QuizzesPublicApi } from '../../../src/modules/quizzes';
import { TeacherAnalyticsSourcesImpl } from '../../../src/modules/analytics/teacher-sources.impl';

// How the teacher's aggregates compose the other modules' ports (AN-5).

describe('TeacherAnalyticsSourcesImpl', () => {
  const settings = new Map([
    ['qa', { ownerId: 'alice', chapterId: 'c1' }],
    ['qd', { ownerId: 'dana', chapterId: null }],
  ]);
  const impl = new TeacherAnalyticsSourcesImpl(
    {} as ChapterOutlineSource,
    {} as ModelOwnerSource,
    {} as ModelAreaNames,
    {
      textureQuestionsUsing: async () => [
        {
          quizId: 'qa',
          name: 'A',
          questions: [{ questionId: 'a1', number: 1, textureId: 't1', areaId: 'area-1' }],
        },
        {
          quizId: 'qd',
          name: 'D',
          questions: [{ questionId: 'd1', number: 1, textureId: 't1', areaId: 'area-1' }],
        },
        {
          quizId: 'qx',
          name: 'deleted',
          questions: [{ questionId: 'x1', number: 1, textureId: 't1', areaId: 'area-1' }],
        },
      ],
    } as unknown as ModelQuizQuestions,
    {
      getQuizSettings: async (ids: readonly string[]) =>
        new Map(ids.flatMap((i) => (settings.has(i) ? [[i, settings.get(i)!]] : []))),
    } as unknown as QuizzesPublicApi,
    {} as AssessmentPublicApi,
  );
  it("only the current owner's quizzes; a deleted quiz (no settings) and a foreign one are left out; the answer key is not passed on", async () => {
    expect(await impl.ownedTextureQuestions('m1', 'alice')).toEqual([
      { quizId: 'qa', questionId: 'a1', textureId: 't1' },
    ]);
    expect(await impl.ownedTextureQuestions('m1', 'dana')).toEqual([
      { quizId: 'qd', questionId: 'd1', textureId: 't1' },
    ]);
  });
  it("a quiz's chapter comes from its settings; none for a quiz without one or a deleted quiz", async () => {
    expect(await impl.quizChapterId('qa')).toBe('c1');
    expect(await impl.quizChapterId('qd')).toBeNull();
    expect(await impl.quizChapterId('qx')).toBeNull();
  });
});
