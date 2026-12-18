import type { RemoteRoute } from '@mish/mf-config/contract';
import { CHAPTERS_BASE_PATH } from '@mish/course-context';

/**
 * Routes of the courses remote under its base path (#381; PV-4, #228); App.tsx renders them and the e2e sweep visits
 * each (W14). The listing is for everyone signed in (a teacher manages, a student sees "Moje kurzy"), the course page
 * for whoever may see the course (CRS-025, a 404 otherwise), creating and editing for teachers (the admin edits too,
 * App.tsx EditGuard; owner or admin the API decides, D1). The examples are the seeded course of the e2e stack
 * (`seed:course`, e2e/lib/route-list.ts resolves it to the id the warm-up created).
 */
export const routes = {
  list: { path: '' },
  create: { path: 'new', role: 'teacher' },
  detail: { path: ':courseId', example: 'seed:course' },
  edit: { path: ':courseId/edit', example: 'seed:course', role: 'teacher' },
} as const satisfies Record<string, RemoteRoute>;

const fill = (template: string, courseId: string) => template.replace(':courseId', encodeURIComponent(courseId));

/** Links inside the remote, relative to the base path the shell mounted it under. */
export const hrefs = {
  list: (basePath: string) => basePath,
  create: (basePath: string) => `${basePath}/${routes.create.path}`,
  detail: (basePath: string, courseId: string) => `${basePath}/${fill(routes.detail.path, courseId)}`,
  edit: (basePath: string, courseId: string) => `${basePath}/${fill(routes.edit.path, courseId)}`,
};

/**
 * "Založit skupinu" of the access form: the groups are pages of the remote chapters (its route `groups`, pinned by
 * routes.test.ts); a plain path, the router is shared.
 */
export const CHAPTER_GROUPS_HREF = `${CHAPTERS_BASE_PATH}/groups`;
