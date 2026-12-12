import { Global, Module } from '@nestjs/common';
import type { ServerFlags } from '@mish/flags/server';
import { DomainEventPublisher, KIT_CONFIG, LearningEventPublisher, type AppConfig } from '@mish/service-kit';
import { FEATURE_FLAGS } from '../flags';
import { releaseCommit } from '../../version/release-commit';
import { AnalyticsPublicApi, AnalyticsPublicApiImpl } from './public-api';
import { LearningRecordedConsumer } from './recorded.consumer';
import { ANALYTICS_CLOCK, RollupScheduler, type Clock } from './rollup.scheduler';

/**
 * The `analytics` module (ADR 0008 R70: learning analytics inside the monolith, no new component). It owns the
 * `analytics_*` collections, the consumer of `LearningEventRecorded`, the monthly rollup and the erasure port. Global,
 * because it provides the kit's LearningEventPublisher bound to its key and to the flag `analytics.collect` (R74,
 * AN-007): producers (`chapters`, `assessment`) inject that class from @mish/service-kit and never import this module
 * (only app.module does; a test pins it). No HTTP routes here: the browser ingest (AN-7) is its own module
 * `ingest/` (LearningIngestModule, registered by app.module: it needs the chapters, models and assessment modules, which
 * this module, used by their producers, must not import), and the teacher routes (reach, problem areas, study impact;
 * AN-5) are in AnalyticsTeacherModule, the student's own (summary AN-6, data and objection AN-8) in AnalyticsMeModule;
 * the export stays planned until AN-9 adds it.
 */
@Global()
@Module({
  providers: [
    {
      provide: LearningEventPublisher,
      inject: [DomainEventPublisher, KIT_CONFIG, FEATURE_FLAGS],
      useFactory: (events: DomainEventPublisher, config: AppConfig, flags: ServerFlags) =>
        new LearningEventPublisher(events, {
          key: config.ANALYTICS_LEARNER_KEY,
          release: releaseCommit(process.env),
          enabled: () => flags.isEnabled('analytics.collect'),
        }),
    },
    { provide: ANALYTICS_CLOCK, useValue: ((): Date => new Date()) satisfies Clock },
    LearningRecordedConsumer,
    RollupScheduler,
    { provide: AnalyticsPublicApi, useClass: AnalyticsPublicApiImpl },
  ],
  exports: [LearningEventPublisher, AnalyticsPublicApi],
})
export class AnalyticsModule {}
