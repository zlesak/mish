import type { RemoteRoute } from '@mish/mf-config/contract';
import { COURSE_PARAM } from '@mish/course-context';

/**
 * Routes of the chapters remote under its base path; App.tsx renders them and the e2e sweep visits each (W14). The
 * detail's example is the seeded chapter of the e2e stack (`seed:<kind>`, resolved by e2e/lib/route-list.ts to the id
 * the warm-up created; chapter ids are server-generated). Creating is for teachers (the shell's role guard); the edit
 * route also admits an admin (App.tsx ManageGuard; `role` here is what the sweep and an anonymous visitor meet), and
 * whether the user may edit this chapter (owner teacher, or an admin) the page and the API decide (D1).
 */
export const routes = {
  list: { path: '' },
  create: { path: 'new', role: 'teacher' },
  detail: { path: ':chapterId', example: 'seed:chapter' },
  edit: { path: ':chapterId/edit', example: 'seed:chapter', role: 'teacher' },
  // Groups (V11-8, #120): managed by the teacher (the admin too, App.tsx ManageGuard); a student joins with a code.
  groups: { path: 'groups', role: 'teacher' },
  group: { path: 'groups/:groupId', example: 'seed:group', role: 'teacher' },
  join: { path: 'join' },
} as const satisfies Record<string, RemoteRoute>;

/** Query parameter of the reader that names the subchapter on screen (the id of its level-1 heading block, #50). */
export const SUBCHAPTER_PARAM = 'subchapter';

/**
 * Query parameter of the reader that names the course the chapter is read in ("Další kapitola", NAV-009). The course
 * pages are the remote courses (#381); both take it from @mish/course-context, with the links between them.
 */
export { COURSE_PARAM };

/** Query parameter of the reader with a text to search for in the chapter (PV-11: a link from a search snippet). */
export const SEARCH_PARAM = 'q';

/** Query parameter of the chapters listing: `1` = "Hledat v obsahu" is on (PV-11, results with snippets). */
export const CONTENT_SEARCH_PARAM = 'content';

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
};
