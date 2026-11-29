import type { RemoteRoute } from '@mish/mf-config/contract';

/**
 * Routes of the models remote under its base path; App.tsx renders them and the e2e sweep visits each (W14). The
 * detail's example is a seeded model of the e2e stack (`seed:<kind>`, e2e/lib/route-list.ts resolves it to the id the
 * warm-up created); model ids are server-generated, so no fixed id would exist.
 */
export const routes = {
  list: { path: '' },
  create: { path: 'novy', role: 'teacher' },
  detail: { path: ':modelId', example: 'seed:model' },
  edit: { path: ':modelId/upravit', example: 'seed:model', role: 'teacher' },
} as const satisfies Record<string, RemoteRoute>;

/** Links inside the remote, relative to the base path the shell mounted it under. */
export const hrefs = {
  list: (basePath: string) => basePath,
  create: (basePath: string) => `${basePath}/${routes.create.path}`,
  detail: (basePath: string, modelId: string) =>
    `${basePath}/${routes.detail.path.replace(':modelId', encodeURIComponent(modelId))}`,
  edit: (basePath: string, modelId: string) =>
    `${basePath}/${routes.edit.path.replace(':modelId', encodeURIComponent(modelId))}`,
};
