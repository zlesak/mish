import { Injectable } from '@nestjs/common';
import type { Principal } from '@mish/service-kit';
import { AssessmentPublicApi } from '../assessment';
import { ChaptersPublicApi, ReadingSummarySource } from '../chapters';
import { ModelAreaNames, ModelsPublicApi } from '../models';
import { QuizzesPublicApi } from '../quizzes';
import { StudentAnalyticsSources } from './me-sources';

/**
 * The real port of "Moje studium": composed from the ports and public APIs the other modules export (AR-03), nothing
 * read from their collections. The reading counts are computed by `chapters` over its own progress; whether a result may
 * name an area is decided by `assessment` with the rule of the result itself (R47).
 */
@Injectable()
export class StudentAnalyticsSourcesImpl extends StudentAnalyticsSources {
  constructor(
    private readonly reading: ReadingSummarySource,
    private readonly quizzesApi: QuizzesPublicApi,
    private readonly chapters: ChaptersPublicApi,
    private readonly assessment: AssessmentPublicApi,
    private readonly areaNamesPort: ModelAreaNames,
    private readonly models: ModelsPublicApi,
  ) {
    super();
  }

  override readingCounts(principal: Principal) {
    return this.reading.readingCounts(principal);
  }

  override async quizzes(quizIds: readonly string[]) {
    const settings = await this.quizzesApi.getQuizSettings(quizIds);
    return new Map([...settings].map(([id, s]) => [id, { name: s.name, chapterId: s.chapterId }] as const));
  }

  override async readableChapters(principal: Principal, chapterIds: readonly string[]) {
    const readable = await this.chapters.filterReadable(principal, chapterIds);
    return readable.length === 0 ? new Map<string, string>() : this.chapters.getChapterNames(readable);
  }

  override revealedTextureQuestions(principal: Principal, picks: readonly { quizId: string; attempt: number }[]) {
    return this.assessment.revealedTextureQuestions(principal, picks);
  }

  override passedResults(principal: Principal, picks: readonly { quizId: string; attempt: number }[]) {
    return this.assessment.passedResults(principal, picks);
  }

  override areaNames(modelId: string, textureId: string) {
    return this.areaNamesPort.getAreaNames(modelId, textureId);
  }

  override modelNames(modelIds: readonly string[]) {
    return this.models.getModelNames(modelIds);
  }
}
