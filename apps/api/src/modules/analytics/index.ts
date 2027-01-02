// Public API of the `analytics` module (AR-03). Only app.module imports it; producers use @mish/service-kit's
// LearningEventPublisher (ADR 0008 R72).
export { AnalyticsModule } from './analytics.module';
export { LearningExportModule } from './export/export.module';
export { LearningIngestModule } from './ingest/ingest.module';
export { AnalyticsPublicApi } from './public-api';
export { LEARNING_EVENTS_BODY_LIMIT, LEARNING_EVENTS_PATH } from './ingest/schema';
export { AnalyticsTeacherModule } from './teacher.module';
export { AnalyticsMeModule } from './me.module';
export { UseSummaryModule } from './summary/use-summary.module';
