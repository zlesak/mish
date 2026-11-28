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
