import { ChapterReachLoader, ModelProblemAreasLoader, QuizStudyImpactLoader } from './teacher.loaders';
import { TeacherAnalytics } from './teacher.service';

/** Everything of the teacher's aggregates except the controller and the port (which tests replace with a fake). */
export const TEACHER_ANALYTICS_PROVIDERS = [
  TeacherAnalytics,
  ChapterReachLoader,
  ModelProblemAreasLoader,
  QuizStudyImpactLoader,
];
