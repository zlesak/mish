// A controllable @mish/auth for component tests: the real session logic with a fake Keycloak (port) and popup.
import { vi } from 'vitest';
import type { OidcPort, TokenSet } from '@mish/auth';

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

export function fakeKeycloak(user: TokenSet | null) {
  const port = {
    signinUrl: vi.fn<OidcPort['signinUrl']>(async ({ mode }) => `https://kc/auth?mode=${mode}`),
    completeSignin: vi.fn<OidcPort['completeSignin']>(async () =>
      user ? { tokens: user, returnTo: '/' } : Promise.reject(new Error('login_required')),
    ),
    refresh: vi.fn<OidcPort['refresh']>(async () =>
      Promise.reject(Object.assign(new Error('invalid_grant'), { name: 'ErrorResponse', error: 'invalid_grant' })),
    ),
    signoutUrl: vi.fn<OidcPort['signoutUrl']>(async () => 'https://kc/logout'),
    clearStaleState: vi.fn<OidcPort['clearStaleState']>(async () => undefined),
  };
  const environment = {
    port,
    navigate: vi.fn<(url: string) => void>(),
    replace: vi.fn<(url: string) => void>(),
    popupSignin: vi.fn(async (_url: string | Promise<string>) => 'https://app/auth-callback.html#code=c&state=s'),
    silentSignin: vi.fn(async (_url: string) => 'https://app/auth-callback.html#code=c&state=s'),
    /** Drafts and queued answers in the browser (@mish/auth, S9). */
    clearLocalData: vi.fn(async () => undefined),
  };
  return { port, environment };
}

/** A fresh @mish/auth module (its singleton) configured with the fake Keycloak. */
export async function freshAuth(user: TokenSet | null) {
  vi.resetModules();
  const auth = await import('@mish/auth');
  const fake = fakeKeycloak(user);
  const client = auth.configureAuth(
    { authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' },
    fake.environment,
  );
  return { auth, client, ...fake };
}
