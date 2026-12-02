import { Inject, Injectable } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { KIT_LOGGER, KIT_MONGO, LearningEventPublisher, type Logger } from '@mish/service-kit';
import { eraseLearner } from './erase';

/** What other parts of the app may ask of `analytics` (AR-03). Producers do not come here: they use the kit's publisher. */
export abstract class AnalyticsPublicApi {
  /**
   * The user's erasure (#110, ADR 0008 R73, AN-004): their statements, preferences and the learning events still in the
   * outbox. Idempotent. Wiring it into the `personal-data-erasure` operation is M4 (#110).
   * A producer's transaction that has not committed yet when this runs is invisible to it, and its event is delivered
   * afterwards: the operation (#110) must block the account first, or repeat the erasure once the user is signed out.
   */
  abstract erase(sub: string): Promise<void>;
}

@Injectable()
export class AnalyticsPublicApiImpl extends AnalyticsPublicApi {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    private readonly learning: LearningEventPublisher,
  ) {
    super();
  }

  async erase(sub: string): Promise<void> {
    const counts = await eraseLearner(this.mongo.db(), this.learning.learnerKeyOf(sub));
    // Counts only: never the subject or the pseudonym (AN-001, nothing personal in logs).
    this.logger.info(
      {
        'event.dataset': 'mish.analytics',
        'event.action': 'analytics-erase',
        'mish.analytics.outbox': counts.outbox,
        'mish.analytics.statements': counts.statements,
        'mish.analytics.preferences': counts.preferences,
      },
      'analytics data of a learner erased',
    );
  }
}
