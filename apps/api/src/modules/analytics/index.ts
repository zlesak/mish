// Public API of the `analytics` module (AR-03). Only app.module imports it; producers use @mish/service-kit's
// LearningEventPublisher (ADR 0008 R72).
export { AnalyticsModule } from './analytics.module';
export { AnalyticsPublicApi } from './public-api';
