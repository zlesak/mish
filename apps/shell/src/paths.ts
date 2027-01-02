/**
 * Paths of the shell's own pages (the remotes' base paths are in remotes.ts, their routes in each remote's routes.ts).
 * App.tsx renders exactly these; the e2e route sweep visits each of them (W14, e2e/lib/route-list.ts), so a new shell
 * page is added here. Every static segment is lowercase words joined by single hyphens, without digits, at most 30
 * characters: the RUM route rule (@mish/rum isRouteTemplate, W12), checked for every route by App.test.tsx.
 *
 * Error pages have no path of their own: 404 is the catch-all, 403 is what a guarded route shows to a user without
 * the role, 500 is what an error boundary shows, and "sign-in unavailable" is what /sign-in and every guarded route
 * (/profile) show when Keycloak does not answer.
 */
export const paths = {
  landing: '/',
  info: '/info',
  signIn: '/sign-in',
  /** The overview after sign-in (#63, R54): a lazy shell page; the landing page `/` stays public. */
  dashboard: '/dashboard',
  profile: '/profile',
  docs: '/help',
  docsGuide: '/help/:guideId',
  /** The admin's search for a person and one person's page (#1061, AUTH-028). */
  people: '/people',
  person: '/people/:personId',
  /** The admin's summary of use (#1061, AN-071). */
  useSummary: '/use-summary',
} as const;

export const personHref = (personId: string) => `${paths.people}/${encodeURIComponent(personId)}`;

/** A guide of the documentation (lazy chunk, M2-13, R37). */
export const docsHref = (guideId: string) => `${paths.docs}/${guideId}`;

/**
 * Routes of the old system that only redirect (#28: the administration centre is gone, teachers manage content where
 * they read it). Not pages: the e2e sweep does not list them, the redirect test covers them.
 */
export const legacyPaths = { administration: '/administration/*' } as const;

/**
 * Shell pages behind sign-in and the realm role they need (RequireRole in App.tsx; the e2e sweep visits them only as a
 * signed-in persona). Every signed-in user has `student` (the realm's default role, D1).
 */
export const pathRoles = {
  [paths.profile]: 'student',
  [paths.dashboard]: 'student',
  [paths.people]: 'admin',
  [paths.person]: 'admin',
  [paths.useSummary]: 'admin',
} as const satisfies Record<string, 'student' | 'teacher' | 'admin'>;

/** Sections of the information page (#39), the targets of the footer links and the documentation icon. */
export const infoSections = [
  'accessibility',
  'privacy',
  'learning-analytics',
  'cookies',
  'licences',
  'help',
  'contact',
] as const;
export type InfoSection = (typeof infoSections)[number];
export const infoHref = (section: InfoSection) => `${paths.info}#${section}`;
