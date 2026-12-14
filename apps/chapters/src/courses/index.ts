// The course pages (PV-4, #228) are one chunk of their own: neither the listing, the reader nor the editor of a chapter
// downloads them (nfr.md budgets; the remote's remoteEntry grows by one chunk entry, not by a shared module).
export { CourseListPage } from './CourseList';
export { CoursePage } from './CoursePage';
export { CourseCreatePage, CourseEditPage } from './CourseEditor';
