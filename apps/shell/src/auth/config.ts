import type { AuthSettings } from '@mish/auth';

/**
 * Keycloak is served by the same origin under /auth (infra/nginx), realm `mish`, public client `mish-spa` with PKCE
 * (infra/keycloak/realm-mish.json, ADR 0004 R16). Same origin keeps CSP `connect-src 'self'` and lets the hidden
 * session-restore frame work without third-party cookies.
 */
export const authSettings = (origin: string): AuthSettings => ({
  authority: `${origin}/auth/realms/mish`,
  clientId: 'mish-spa',
});

/** Query parameter of /prihlaseni with the page to return to (`/prihlaseni?navrat=/models/novy`). */
export const RETURN_PARAM = 'navrat';

/** Keycloak's account console of the realm ("Spravovat účet", #62): name, e-mail and password live there. */
export const accountUrl = (origin: string): string => `${authSettings(origin).authority}/account`;

/**
 * Where a role comes from (D2, #62 as read in PLAN §1): the token carries realm roles only, no `groups` claim, so the
 * origin is derived from the role. `student` is the realm's default role (everyone signed in); the others come from
 * the groups in infra/keycloak/realm-mish.json.
 */
export const roleGroups = { teacher: 'MISH-ucitele', admin: 'MISH-spravci' } as const;
