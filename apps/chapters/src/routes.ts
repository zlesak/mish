import type { RemoteRoute } from '@mish/mf-config/contract';

/**
 * Routes of the chapters remote under its base path; App.tsx renders them and the e2e sweep visits each (W14). The
 * detail's example is the seeded chapter of the e2e stack (`seed:<kind>`, resolved by e2e/lib/route-list.ts to the id
 * the warm-up created; chapter ids are server-generated). Creating is for teachers (the shell's role guard); the edit
 * route also admits an admin (App.tsx EditGuard; `role` here is what the sweep and an anonymous visitor meet), and
 * whether the user may edit this chapter (owner teacher, or an admin) the page and the API decide (D1).
 */
export const routes = {
  list: { path: '' },
  create: { path: 'novy', role: 'teacher' },
  detail: { path: ':chapterId', example: 'seed:chapter' },
  edit: { path: ':chapterId/upravit', example: 'seed:chapter', role: 'teacher' },
} as const satisfies Record<string, RemoteRoute>;

/** Query parameter of the reader that names the subchapter on screen (the id of its level-1 heading block, #50). */
export const SUBCHAPTER_PARAM = 'podkapitola';

/** Links inside the remote, relative to the base path the shell mounted it under. */
export const hrefs = {
  list: (basePath: string) => basePath,
  create: (basePath: string) => `${basePath}/${routes.create.path}`,
  detail: (basePath: string, chapterId: string, subchapterId?: string | null) =>
    `${basePath}/${routes.detail.path.replace(':chapterId', encodeURIComponent(chapterId))}` +
    (subchapterId ? `?${SUBCHAPTER_PARAM}=${encodeURIComponent(subchapterId)}` : ''),
  edit: (basePath: string, chapterId: string) =>
    `${basePath}/${routes.edit.path.replace(':chapterId', encodeURIComponent(chapterId))}`,
};
