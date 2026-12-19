import type { RemoteRoute } from '@mish/mf-config/contract';

/**
 * Routes of the courses remote under its base path (#381; PV-4, #228); App.tsx renders them and the e2e sweep visits
 * each (W14). The listing is for everyone signed in (a teacher manages, a student sees "Moje kurzy"), the course page
 * for whoever may see the course (CRS-025, a 404 otherwise), creating and editing for teachers (the admin edits too,
 * App.tsx ManageGuard; owner or admin the API decides, D1). The examples are the seeded course and group of the e2e
 * stack (`seed:course`, `seed:group`; e2e/lib/route-list.ts resolves them to the ids the warm-up created).
 *
 * Groups (V11-8, #120; here since #457, the screens were in the remote chapters before): managed by the teacher (the
 * admin too, App.tsx ManageGuard); a student only joins with a code. react-router ranks the static `groups` and `join`
 * above `:courseId`, so no course id can shadow them.
 */
export const routes = {
  list: { path: '' },
  create: { path: 'new', role: 'teacher' },
  groups: { path: 'groups', role: 'teacher' },
  group: { path: 'groups/:groupId', example: 'seed:group', role: 'teacher' },
  join: { path: 'join' },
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
  groups: (basePath: string) => `${basePath}/${routes.groups.path}`,
  group: (basePath: string, groupId: string) =>
    `${basePath}/${routes.group.path.replace(':groupId', encodeURIComponent(groupId))}`,
  join: (basePath: string) => `${basePath}/${routes.join.path}`,
};
