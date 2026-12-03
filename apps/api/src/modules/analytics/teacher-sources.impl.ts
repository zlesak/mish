import { Injectable } from '@nestjs/common';
import { AssessmentPublicApi } from '../assessment';
import { ChapterOutlineSource } from '../chapters';
import { ModelAreaNames, ModelOwnerSource, ModelQuizQuestions } from '../models';
import { QuizzesPublicApi } from '../quizzes';
import { TeacherAnalyticsSources, type TextureQuestionRef } from './teacher-sources';

/**
 * The real port of the teacher's aggregates: composed from the ports and public APIs the other modules export (AR-03),
 * nothing read from their collections. The quizzes of a model's owner = those of `ModelQuizQuestions` whose current
 * owner (`QuizzesPublicApi.getQuizSettings`) is the model's owner; a deleted quiz has no settings, so its results are not
 * counted (its owner is not "current" any more, R49).
 */
@Injectable()
export class TeacherAnalyticsSourcesImpl extends TeacherAnalyticsSources {
  constructor(
    private readonly outlines: ChapterOutlineSource,
    private readonly modelOwners: ModelOwnerSource,
    private readonly areaNameSource: ModelAreaNames,
    private readonly modelQuizzes: ModelQuizQuestions,
    private readonly quizzes: QuizzesPublicApi,
    private readonly assessment: AssessmentPublicApi,
  ) {
    super();
  }

  override chapter(chapterId: string) {
    return this.outlines.getOutline(chapterId);
  }

  override modelOwner(modelId: string) {
    return this.modelOwners.getOwner(modelId);
  }

  override quizOwnership(quizId: string) {
    return this.assessment.quizOwnership(quizId);
  }

  override async quizChapterId(quizId: string): Promise<string | null> {
    return (await this.quizzes.getQuizSettings([quizId])).get(quizId)?.chapterId ?? null;
  }

  override async ownedTextureQuestions(modelId: string, ownerId: string): Promise<readonly TextureQuestionRef[]> {
    const uses = await this.modelQuizzes.textureQuestionsUsing(modelId);
    if (uses.length === 0) return [];
    const settings = await this.quizzes.getQuizSettings(uses.map((u) => u.quizId));
    return uses
      .filter((u) => settings.get(u.quizId)?.ownerId === ownerId)
      .flatMap((u) => u.questions.map((q) => ({ quizId: u.quizId, questionId: q.questionId, textureId: q.textureId })));
  }

  override areaNames(modelId: string, textureId: string) {
    return this.areaNameSource.getAreaNames(modelId, textureId);
  }
}
