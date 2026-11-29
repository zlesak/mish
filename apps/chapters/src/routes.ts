import type { RemoteRoute } from '@mish/mf-config/contract';

/**
 * Routes of the chapters remote under its base path; App.tsx renders them and the e2e sweep visits each (W14). The
 * detail's example is the seeded chapter of the e2e stack (`seed:<kind>`, resolved by e2e/lib/route-list.ts to the id
 * the warm-up created; chapter ids are server-generated).
 */
export const routes = {
  list: { path: '' },
  detail: { path: ':chapterId', example: 'seed:chapter' },
} as const satisfies Record<string, RemoteRoute>;

/** Query parameter of the reader that names the subchapter on screen (the id of its level-1 heading block, #50). */
export const SUBCHAPTER_PARAM = 'podkapitola';

/** Links inside the remote, relative to the base path the shell mounted it under. */
export const hrefs = {
  list: (basePath: string) => basePath,
  detail: (basePath: string, chapterId: string, subchapterId?: string | null) =>
    `${basePath}/${routes.detail.path.replace(':chapterId', encodeURIComponent(chapterId))}` +
    (subchapterId ? `?${SUBCHAPTER_PARAM}=${encodeURIComponent(subchapterId)}` : ''),
};
