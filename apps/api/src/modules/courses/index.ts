// Public API of the `courses` module (AR-03). Other modules import only from here.
export { CoursesModule } from './courses.module';
export { CoursesPublicApi } from './public-api';
export { CourseChapterDirectory, type CourseChapterAccess, type CourseChapterFacts } from './ports';
export type { CourseStudentScope } from './courses.service';
