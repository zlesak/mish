import { Inject, Injectable } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import type { ServerFlags } from '@mish/flags/server';
import { KIT_MONGO } from '@mish/service-kit';
import { FEATURE_FLAGS } from '../flags';
import { modelProblemAreas, type ModelProblemAreas } from './areas';
import { objectors } from './exclusions';
import { chapterReach, type ChapterReach } from './reach';
import { quizStudyImpact, type QuizStudyImpact } from './study-impact';
import { TeacherAnalyticsSources } from './teacher-sources';

/**
 * The three teacher aggregates (AN-5, ADR 0008 R75): each already authorized by the guard (the loaders made the owner
 * facts), so this only computes. Every one leaves out the learners with an objection (AN-052) and returns aggregates,
 * never a record of one learner (R77).
 */
@Injectable()
export class TeacherAnalytics {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly sources: TeacherAnalyticsSources,
    @Inject(FEATURE_FLAGS) private readonly flags: ServerFlags,
  ) {}

  async chapterReach(chapterId: string, outline: readonly { id: string; title: string }[]): Promise<ChapterReach> {
    const measured = await this.flags.isEnabled('analytics.reading-time');
    return chapterReach(this.mongo.db(), chapterId, outline, await objectors(this.mongo.db()), measured);
  }

  async modelProblemAreas(modelId: string, ownerId: string | null): Promise<ModelProblemAreas> {
    // A model without an owner has no owner's quizzes: only an admin gets here, and sees an empty list.
    const questions = ownerId === null ? [] : await this.sources.ownedTextureQuestions(modelId, ownerId);
    return modelProblemAreas(
      this.mongo.db(),
      modelId,
      questions,
      (textureId) => this.sources.areaNames(modelId, textureId),
      await objectors(this.mongo.db()),
    );
  }

  async quizStudyImpact(quizId: string): Promise<QuizStudyImpact> {
    const chapterId = await this.sources.quizChapterId(quizId);
    const chapter = chapterId === null ? null : await this.sources.chapter(chapterId);
    return quizStudyImpact(
      this.mongo.db(),
      quizId,
      chapterId,
      chapter?.subchapters.map((s) => s.id) ?? [],
      await objectors(this.mongo.db()),
    );
  }
}
