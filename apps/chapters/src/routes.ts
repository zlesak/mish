import type { RemoteRoute } from '@mish/mf-config/contract';

/**
 * Routes of the chapters remote under its base path; App.tsx renders them and the e2e sweep visits each (W14). The
 * detail's example is the seeded chapter of the e2e stack (`seed:<kind>`, resolved by e2e/lib/route-list.ts to the id
 * the warm-up created; chapter ids are server-generated). Creating is for teachers (the shell's role guard); the edit
 * route also admits an admin (App.tsx ManageGuard; `role` here is what the sweep and an anonymous visitor meet), and
 * whether the user may edit this chapter (owner teacher, or an admin) the page and the API decide (D1).
 */
export const routes = {
  list: { path: '' },
  create: { path: 'novy', role: 'teacher' },
  detail: { path: ':chapterId', example: 'seed:chapter' },
  edit: { path: ':chapterId/upravit', example: 'seed:chapter', role: 'teacher' },
  // Groups (V11-8, #120): managed by the teacher (the admin too, App.tsx ManageGuard); a student joins with a code.
  groups: { path: 'skupiny', role: 'teacher' },
  group: { path: 'skupiny/:groupId', example: 'seed:group', role: 'teacher' },
  join: { path: 'zapis' },
  // Courses (PV-4, #228): the listing for everyone signed in (a teacher manages, a student sees "Moje kurzy"), the
  // course page for whoever may see the course (CRS-025, a 404 otherwise), creating and editing for teachers (the admin
  // edits too, App.tsx ManageGuard; owner or admin the API decides, D1).
  courses: { path: 'kurzy' },
  courseCreate: { path: 'kurzy/novy', role: 'teacher' },
  course: { path: 'kurzy/:courseId', example: 'seed:course' },
  courseEdit: { path: 'kurzy/:courseId/upravit', example: 'seed:course', role: 'teacher' },
} as const satisfies Record<string, RemoteRoute>;

/** Query parameter of the reader that names the subchapter on screen (the id of its level-1 heading block, #50). */
export const SUBCHAPTER_PARAM = 'podkapitola';

/** Query parameter of the reader that names the course the chapter is read in ("Další kapitola", NAV-009). */
export const COURSE_PARAM = 'kurz';

/** Query parameter of the reader with a text to search for in the chapter (PV-11: a link from a search snippet). */
export const SEARCH_PARAM = 'hledat';

/** Query parameter of the chapters listing: `1` = "Hledat v obsahu" is on (PV-11, results with snippets). */
export const CONTENT_SEARCH_PARAM = 'obsah';

/** Links inside the remote, relative to the base path the shell mounted it under. */
export const hrefs = {
  list: (basePath: string) => basePath,
  create: (basePath: string) => `${basePath}/${routes.create.path}`,
  detail: (basePath: string, chapterId: string, subchapterId?: string | null) =>
    `${basePath}/${routes.detail.path.replace(':chapterId', encodeURIComponent(chapterId))}` +
    (subchapterId ? `?${SUBCHAPTER_PARAM}=${encodeURIComponent(subchapterId)}` : ''),
  edit: (basePath: string, chapterId: string) =>
    `${basePath}/${routes.edit.path.replace(':chapterId', encodeURIComponent(chapterId))}`,
  groups: (basePath: string) => `${basePath}/${routes.groups.path}`,
  group: (basePath: string, groupId: string) =>
    `${basePath}/${routes.group.path.replace(':groupId', encodeURIComponent(groupId))}`,
  join: (basePath: string) => `${basePath}/${routes.join.path}`,
  courses: (basePath: string) => `${basePath}/${routes.courses.path}`,
  courseCreate: (basePath: string) => `${basePath}/${routes.courseCreate.path}`,
  course: (basePath: string, courseId: string) =>
    `${basePath}/${routes.course.path.replace(':courseId', encodeURIComponent(courseId))}`,
  courseEdit: (basePath: string, courseId: string) =>
    `${basePath}/${routes.courseEdit.path.replace(':courseId', encodeURIComponent(courseId))}`,
  /** A chapter read in a course: the reader offers "Další kapitola" in that course's order (NAV-009). */
  chapterInCourse: (basePath: string, chapterId: string, courseId: string) =>
    `${basePath}/${routes.detail.path.replace(':chapterId', encodeURIComponent(chapterId))}?${COURSE_PARAM}=${encodeURIComponent(courseId)}`,
};
