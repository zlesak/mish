import type { RemoteRoute } from '@mish/mf-config/contract';

/**
 * Routes of the quizzes remote under its base path; App.tsx renders them and the e2e sweep visits each (W14). The
 * detail, edit and overview examples are the seeded quiz of the e2e stack (`seed:quiz`, e2e/lib/seeding.ts; quiz ids
 * are server-generated). The attempt example stays a placeholder: the player of the seeded quiz shows a running
 * attempt when there is one, so the sweep does not depend on it (M3-9 decides). Creating and the attempt overview are for
 * teachers (the shell's role guard); the edit route also admits an admin (App.tsx EditGuard; `role` here is what the
 * sweep and an anonymous visitor meet), and whether the user may edit this quiz the page and the API decide (D1).
 * `results` (no quiz id) is "Moje výsledky" of a student and of a teacher alike (#61); `results/:resultId` is one
 * finished attempt.
 */
export const routes = {
  list: { path: '' },
  create: { path: 'new', role: 'teacher' },
  detail: { path: ':quizId', example: 'seed:quiz' },
  edit: { path: ':quizId/edit', example: 'seed:quiz', role: 'teacher' },
  attempt: { path: ':quizId/attempt', example: 'sample-quiz' },
  trial: { path: ':quizId/trial', example: 'seed:quiz', role: 'teacher' },
  overview: { path: ':quizId/results', example: 'seed:quiz', role: 'teacher' },
  students: { path: ':quizId/results/students', example: 'seed:quiz', role: 'teacher' },
  results: { path: 'results' },
  result: { path: 'results/:resultId', example: 'sample-result' },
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
  trial: (basePath: string, quizId: string) => `${basePath}/${fill(routes.trial.path, { quizId })}`,
  overview: (basePath: string, quizId: string) => `${basePath}/${fill(routes.overview.path, { quizId })}`,
  students: (basePath: string, quizId: string) => `${basePath}/${fill(routes.students.path, { quizId })}`,
  results: (basePath: string) => `${basePath}/${routes.results.path}`,
  result: (basePath: string, resultId: string) => `${basePath}/${fill(routes.result.path, { resultId })}`,
};

/**
 * The navigation state of a press on "Spustit kvíz" (or "Zkusit znovu"): only such a step to the attempt page starts an
 * attempt (#714). The player removes it from the history entry at once.
 */
export const START_STATE = { start: true } as const;

/** The navigation state of "Spojit s kapitolou": the editor opens with the keyboard on the field of this finding. */
export const JOIN_STATE = { field: '/chapterId' } as const;

/**
 * For the `onClick` of a link that starts an attempt (#716): the address changes with the first press, before the next
 * page is up, so a double click or a repeated Enter would add a second history entry.
 */
export function pressOnce(event: { preventDefault: () => void; currentTarget: HTMLAnchorElement }): void {
  if (event.currentTarget.pathname === window.location.pathname) event.preventDefault();
}
