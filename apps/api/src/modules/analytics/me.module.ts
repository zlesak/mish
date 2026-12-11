import { Module } from '@nestjs/common';
import { AssessmentModule } from '../assessment';
import { ChaptersModule } from '../chapters';
import { ModelsModule } from '../models';
import { QuizzesModule } from '../quizzes';
import { AnalyticsMeController } from './me.controller';
import { MY_LEARNING_PROVIDERS } from './me.providers';
import { LEARNING_PREFERENCES_PROVIDERS, LearningPreferencesController } from './preferences.controller';
import { StudentAnalyticsSources } from './me-sources';
import { StudentAnalyticsSourcesImpl } from './me-sources.impl';

/**
 * "Moje studium" of a student (AN-6, ADR 0008 R76) and "Data o mém učení" with the objection (AN-8, R74): a module of its own beside `AnalyticsModule` and
 * `AnalyticsTeacherModule` (which only need Mongo and the kit and stay importable alone in tests). It reads the other
 * modules through their exported ports (me-sources.impl.ts), so only app.module imports it, after the modules it depends on.
 */
@Module({
  imports: [ChaptersModule, ModelsModule, QuizzesModule, AssessmentModule],
  controllers: [AnalyticsMeController, LearningPreferencesController],
  providers: [
    ...MY_LEARNING_PROVIDERS,
    ...LEARNING_PREFERENCES_PROVIDERS,
    { provide: StudentAnalyticsSources, useClass: StudentAnalyticsSourcesImpl },
  ],
})
export class AnalyticsMeModule {}
