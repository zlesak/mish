import { Controller, Get, Param } from '@nestjs/common';
import { LoadedResource, Operation, type ResourceFacts } from '@mish/service-kit';
import { ChapterReachLoader, ModelProblemAreasLoader, QuizStudyImpactLoader } from './teacher.loaders';
import { TeacherAnalytics } from './teacher.service';

/**
 * docs/api/analytics.yaml, the teacher's three aggregates (AN-5, ADR 0008 R75, R77): chapter reach, problem areas of a
 * model, study and result of a quiz. Each is a matrix operation of its own (`chapter.read-reach`,
 * `model.read-problem-areas`, `quiz.read-study-impact`); the owner is decided by the guard from the loader's facts.
 */
@Controller('analytics')
export class AnalyticsTeacherController {
  constructor(private readonly analytics: TeacherAnalytics) {}

  @Get('chapters/:chapterId/reach')
  @Operation('getChapterReach', { load: ChapterReachLoader })
  reach(@Param('chapterId') chapterId: string, @LoadedResource() resource: ResourceFacts) {
    return this.analytics.chapterReach(chapterId, resource.entity as { id: string; title: string }[]);
  }

  @Get('models/:modelId/problem-areas')
  @Operation('getModelProblemAreas', { load: ModelProblemAreasLoader })
  problemAreas(@Param('modelId') modelId: string, @LoadedResource() resource: ResourceFacts) {
    return this.analytics.modelProblemAreas(modelId, resource.entity as string | null);
  }

  @Get('quizzes/:quizId/study-impact')
  @Operation('getQuizStudyImpact', { load: QuizStudyImpactLoader })
  studyImpact(@Param('quizId') quizId: string) {
    return this.analytics.quizStudyImpact(quizId);
  }
}
