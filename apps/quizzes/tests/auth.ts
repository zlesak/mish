// A controllable @mish/auth for component tests (as apps/shell/tests/auth.ts and apps/models): the real session logic with a fake
// Keycloak port, so the remote sees exactly the states the shell produces (restoring, anonymous, signed in).
import { vi } from 'vitest';
import { configureAuth, getAuthClient, type OidcPort, type TokenSet } from '@mish/auth';

const b64 = (value: unknown) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

export const tokensFor = (sub: string, roles: string[], name = sub): TokenSet => ({
  accessToken: `${b64({ alg: 'none' })}.${b64({ sub, name, realm_access: { roles } })}.x`,
  refreshToken: `refresh-${sub}`,
  idToken: `id-${sub}`,
  // Longer than a whole test file takes on a slow runner: after it no request is sent any more.
  expiresAt: Date.now() + 3_600_000,
});

/** Configures the page's auth client with a fake Keycloak; `restore()` then signs `user` in, or leaves it anonymous. */
export function fakeAuth(user: TokenSet | null) {
  const port = {
    signinUrl: vi.fn<OidcPort['signinUrl']>(
      async ({ mode, returnTo }) => `https://kc/auth?mode=${mode}&back=${returnTo}`,
    ),
    completeSignin: vi.fn<OidcPort['completeSignin']>(async () =>
      user ? { tokens: user, returnTo: '/' } : Promise.reject(new Error('login_required')),
    ),
    refresh: vi.fn<OidcPort['refresh']>(async () => Promise.reject(new Error('invalid_grant'))),
    signoutUrl: vi.fn<OidcPort['signoutUrl']>(async () => 'https://kc/logout'),
    clearStaleState: vi.fn<OidcPort['clearStaleState']>(async () => undefined),
  };
  const navigate = vi.fn<(url: string) => void>();
  /** The page given up for another person (a test that gets there needs its own file: the client stays given up). */
  const replace = vi.fn<(url: string) => void>();
  configureAuth(
    { authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' },
    {
      port,
      navigate,
      replace,
      popupSignin: async () => 'https://app/auth-callback.html#code=c&state=s',
      silentSignin: async () => 'https://app/auth-callback.html#code=c&state=s',
    },
  );
  return { port, navigate, replace, restore: () => getAuthClient().restore() };
}
