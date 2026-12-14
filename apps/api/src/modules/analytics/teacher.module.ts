import { Module } from '@nestjs/common';
import { AssessmentModule } from '../assessment';
import { ChaptersModule } from '../chapters';
import { ModelsModule } from '../models';
import { QuizzesModule } from '../quizzes';
import { SelectionHeatmapController, SelectionHeatmapLoader, SelectionHeatmapSources } from './heatmap.controller';
import { SelectionHeatmapSourcesImpl } from './heatmap-sources.impl';
import { AnalyticsTeacherController } from './teacher.controller';
import { TEACHER_ANALYTICS_PROVIDERS } from './teacher.providers';
import { TeacherAnalyticsSources } from './teacher-sources';
import { TeacherAnalyticsSourcesImpl } from './teacher-sources.impl';

/**
 * The teacher's aggregates of the analytics (AN-5, ADR 0008 R75): chapter reach, problem areas of a model, study and result
 * of a quiz. A module of its own beside `AnalyticsModule` (which only needs Mongo and the kit and stays importable alone
 * in tests): it reads the owners and outlines of the other modules through their exported ports (teacher-sources.impl.ts),
 * so only app.module imports it, after the modules it depends on.
 */
@Module({
  imports: [ChaptersModule, ModelsModule, QuizzesModule, AssessmentModule],
  controllers: [AnalyticsTeacherController, SelectionHeatmapController], // PV-9: the heatmap (#326)
  providers: [
    ...TEACHER_ANALYTICS_PROVIDERS,
    { provide: TeacherAnalyticsSources, useClass: TeacherAnalyticsSourcesImpl },
    SelectionHeatmapLoader,
    { provide: SelectionHeatmapSources, useClass: SelectionHeatmapSourcesImpl },
  ],
})
export class AnalyticsTeacherModule {}
