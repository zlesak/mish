import type { RemoteRoute } from '@mish/mf-config/contract';

/**
 * Routes of the quizzes remote under its base path; App.tsx renders them and the e2e sweep visits each (W14). The
 * detail, edit and overview examples are the seeded quiz of the e2e stack (`seed:quiz`, e2e/lib/seeding.ts; quiz ids
 * are server-generated). The attempt example stays a placeholder: visiting the player starts a timed attempt, which a
 * route sweep must not do to the seeded quiz (M3-9 decides). Creating and the attempt overview are for
 * teachers (the shell's role guard); the edit route also admits an admin (App.tsx EditGuard; `role` here is what the
 * sweep and an anonymous visitor meet), and whether the user may edit this quiz the page and the API decide (D1).
 * `vysledky` (no quiz id) is "Moje výsledky" of a student and of a teacher alike (#61); `vysledky/:resultId` is one
 * finished attempt.
 */
export const routes = {
  list: { path: '' },
  create: { path: 'novy', role: 'teacher' },
  detail: { path: ':quizId', example: 'seed:quiz' },
  edit: { path: ':quizId/upravit', example: 'seed:quiz', role: 'teacher' },
  attempt: { path: ':quizId/pokus', example: 'ukazkovy-kviz' },
  overview: { path: ':quizId/vysledky', example: 'seed:quiz', role: 'teacher' },
  results: { path: 'vysledky' },
  result: { path: 'vysledky/:resultId', example: 'ukazkovy-vysledek' },
} as const satisfies Record<string, RemoteRoute>;

const fill = (template: string, params: Record<string, string>) =>
  Object.entries(params).reduce((path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)), template);

/** Links inside the remote, relative to the base path the shell mounted it under. */
export const hrefs = {
  list: (basePath: string) => basePath,
  create: (basePath: string) => `${basePath}/${routes.create.path}`,
  detail: (basePath: string, quizId: string) => `${basePath}/${fill(routes.detail.path, { quizId })}`,
  edit: (basePath: string, quizId: string) => `${basePath}/${fill(routes.edit.path, { quizId })}`,
  attempt: (basePath: string, quizId: string) => `${basePath}/${fill(routes.attempt.path, { quizId })}`,
  overview: (basePath: string, quizId: string) => `${basePath}/${fill(routes.overview.path, { quizId })}`,
  results: (basePath: string) => `${basePath}/${routes.results.path}`,
  result: (basePath: string, resultId: string) => `${basePath}/${fill(routes.result.path, { resultId })}`,
};
