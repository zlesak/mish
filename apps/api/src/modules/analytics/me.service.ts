import { Inject, Injectable } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { KIT_MONGO, LearningEventPublisher, type Principal } from '@mish/service-kit';
import { objectors } from './exclusions';
import { myLearningSummary, type LearningSummary } from './me';
import { StudentAnalyticsSources } from './me-sources';

/**
 * getMyLearningSummary (AN-6): the pseudonym is derived here from the caller's own token (the kit's publisher holds the
 * key, AN-001); no operation takes a user id (AN-030).
 */
@Injectable()
export class MyLearning {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly learning: LearningEventPublisher,
    private readonly sources: StudentAnalyticsSources,
  ) {}

  async summary(principal: Principal): Promise<LearningSummary> {
    const db = this.mongo.db();
    return myLearningSummary(
      db,
      this.learning.learnerKeyOf(principal.sub),
      principal,
      this.sources,
      await objectors(db),
    );
  }
}
