import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  createAuthClient,
  SessionUserChangedError,
  SignInServiceError,
  type AuthClient,
  type OidcPort,
  type TokenSet,
} from '../src/session';
import { fakeJwt, tokenEndpointError } from './fake-jwt';

const MINUTE = 60_000;
let serial = 0;

function tokens(roles: string[] = ['student'], lifetimeMs = 5 * MINUTE): TokenSet {
  serial += 1;
  return {
    accessToken: fakeJwt({ sub: 'u-1', name: 'Bart', realm_access: { roles }, n: serial }),
    refreshToken: `refresh-${serial}`,
    idToken: `id-${serial}`,
    expiresAt: Date.now() + lifetimeMs,
  };
}

type Fn<T extends (...args: never[]) => unknown> = Mock<T>;
type PortMock = { [K in keyof OidcPort]: Fn<OidcPort[K]> };

function fakePort(overrides: Partial<PortMock> = {}): PortMock {
  return {
    signinUrl: vi.fn<OidcPort['signinUrl']>(async ({ returnTo }) => `https://kc/auth?return=${returnTo}`),
    completeSignin: vi.fn<OidcPort['completeSignin']>(async () => ({ tokens: tokens(), returnTo: '/models' })),
    refresh: vi.fn<OidcPort['refresh']>(async () => tokens()),
    signoutUrl: vi.fn<OidcPort['signoutUrl']>(async () => 'https://kc/logout'),
    clearStaleState: vi.fn<OidcPort['clearStaleState']>(async () => undefined),
    ...overrides,
  };
}

interface Env {
  navigate: Fn<(url: string) => void>;
  replace: Fn<(url: string) => void>;
  popupSignin: Fn<(url: string | Promise<string>) => Promise<string>>;
  silentSignin: Fn<(url: string) => Promise<string>>;
  clearLocalData: Fn<() => Promise<void>>;
  endPage: Fn<(otherUser: boolean, forget?: () => Promise<void>) => void>;
  announce: Fn<(userId: string, signedOutAt?: number) => void>;
}

/** What another tab of this browser says: who signed in there, or (with `signedOutAt`, when) out. */
let signedInElsewhere: (userId: string, signedOutAt?: number) => void;

let client: AuthClient;
let env: Env;
let port: PortMock;
let fetchMock: Fn<typeof fetch>;

function setup(portOverrides: Partial<PortMock> = {}) {
  port = fakePort(portOverrides);
  env = {
    navigate: vi.fn<(url: string) => void>(),
    replace: vi.fn<(url: string) => void>(),
    popupSignin: vi.fn(async (_url: string | Promise<string>) => 'https://app/sign-in#code=c2&state=s2'),
    silentSignin: vi.fn(async (_url: string) => 'https://app/auth-callback.html#error=login_required&state=s3'),
    clearLocalData: vi.fn(async () => undefined),
    endPage: vi.fn<(otherUser: boolean, forget?: () => Promise<void>) => void>(),
    announce: vi.fn<(userId: string, signedOutAt?: number) => void>(),
  };
  client = createAuthClient({
    loadPort: async () => port,
    navigate: env.navigate,
    replace: env.replace,
    popupSignin: env.popupSignin,
    silentSignin: env.silentSignin,
    clearLocalData: env.clearLocalData,
    endPage: env.endPage,
    origin: 'https://app',
  });
  client.joinOtherTabs((heard) => {
    signedInElsewhere = heard;
    return env.announce;
  });
}

async function signIn() {
  await client.completeSignIn('https://app/sign-in#code=c&state=s');
}

const authorization = (call: unknown[]) =>
  new Headers((call[1] as RequestInit | undefined)?.headers).get('authorization');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  fetchMock = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  setup();
});

afterEach(() => {
  client.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe('sign-in and state', () => {
  it('starts restoring; signIn navigates to the authorization request with the current place to return to', async () => {
    expect(client.getState()).toEqual({ status: 'restoring' });
    await client.signIn('/models?page=2');
    expect(port.signinUrl).toHaveBeenCalledWith({ returnTo: '/models?page=2', mode: 'redirect' });
    expect(env.navigate).toHaveBeenCalledWith('https://kc/auth?return=/models?page=2');
  });

  it('the callback signs the user in (roles from the token) and returns where the user came from', async () => {
    const seen: string[] = [];
    client.subscribe(() => seen.push(client.getState().status));
    const returnTo = await client.completeSignIn('https://app/sign-in#code=c&state=s');
    expect(returnTo).toBe('/models');
    expect(client.getState()).toEqual({ status: 'signed-in', user: { id: 'u-1', name: 'Bart', roles: ['student'] } });
    expect(seen).toEqual(['signed-in']);
  });

  it('signIn never carries a foreign returnTo (open redirect)', async () => {
    await client.signIn('https://evil.example/x');
    expect(port.signinUrl).toHaveBeenCalledWith({ returnTo: '/', mode: 'redirect' });
  });

  it('the callback returns only to this origin, whatever the state carried', async () => {
    port.completeSignin.mockResolvedValueOnce({ tokens: tokens(), returnTo: '//evil.example/x' });
    expect(await client.completeSignIn('https://app/sign-in#code=c&state=s')).toBe('/');
  });

  it('restore at start-up: Keycloak session (prompt=none in a hidden frame) → signed in without a page change', async () => {
    env.silentSignin.mockResolvedValueOnce('https://app/auth-callback.html#code=c9&state=s9');
    await client.restore();
    expect(port.signinUrl).toHaveBeenCalledWith({ returnTo: '/', mode: 'silent' });
    expect(port.completeSignin).toHaveBeenCalledWith('https://app/auth-callback.html#code=c9&state=s9', {
      patient: true,
    });
    expect(client.getState().status).toBe('signed-in');
    expect(env.navigate).not.toHaveBeenCalled();
  });

  it('restore without a Keycloak session (login_required) or with an unreachable Keycloak → anonymous', async () => {
    port.completeSignin.mockRejectedValueOnce(new Error('login_required'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await client.restore();
    expect(client.getState()).toEqual({ status: 'anonymous' });
    setup({ signinUrl: vi.fn(async () => Promise.reject(new Error('metadata unreachable'))) });
    await client.restore();
    expect(client.getState()).toEqual({ status: 'anonymous' });
  });

  it('a request made while restoring waits for the result instead of going out without a token', async () => {
    env.silentSignin.mockResolvedValueOnce('https://app/auth-callback.html#code=c9&state=s9');
    const pending = client.authFetch('/api/chapters');
    await vi.advanceTimersByTimeAsync(10);
    expect(fetchMock).not.toHaveBeenCalled();
    await client.restore();
    await pending;
    expect(authorization(fetchMock.mock.calls[0]!)).toMatch(/^Bearer /);
  });

  it('a failed callback leaves the user anonymous and returns home', async () => {
    setup({ completeSignin: vi.fn(async () => Promise.reject(new Error('state mismatch'))) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await client.completeSignIn('https://app/sign-in#code=c&state=x')).toBe('/');
    expect(client.getState().status).toBe('anonymous');
  });

  it('signOut forgets the tokens and goes to the end-session endpoint with the id token', async () => {
    await signIn();
    await client.signOut();
    expect(port.signoutUrl).toHaveBeenCalledWith(expect.stringMatching(/^id-/));
    expect(env.navigate).toHaveBeenCalledWith('https://kc/logout');
    expect(await client.getAccessToken()).toBeNull();
  });

  it('DEVCR-V4 NIT 2: a sign-out that cannot start (Keycloak unreachable) keeps the session and rejects', async () => {
    await signIn();
    const before = await client.getAccessToken();
    port.signoutUrl.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(client.signOut()).rejects.toThrow();
    expect(env.navigate).not.toHaveBeenCalled();
    expect(client.getState().status).toBe('signed-in');
    expect(await client.getAccessToken()).toBe(before);
  });

  it('S9 (R57, R65): signOut deletes the data kept in the browser before it leaves for Keycloak', async () => {
    await signIn();
    const order: string[] = [];
    env.clearLocalData.mockImplementation(async () => void order.push('clear'));
    env.navigate.mockImplementation(() => void order.push('navigate'));
    await client.signOut();
    expect(order).toEqual(['clear', 'navigate']);
  });

  it('S9: a failing deletion of the local data never keeps the user signed in', async () => {
    await signIn();
    env.clearLocalData.mockRejectedValueOnce(new Error('quota'));
    await client.signOut();
    expect(env.navigate).toHaveBeenCalledWith('https://kc/logout');
  });

  it('S9 (DEVCR MAJOR-3): signOut waits until the deletion has finished before it leaves', async () => {
    await signIn();
    let finish: () => void = () => undefined;
    env.clearLocalData.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
    const out = client.signOut();
    await vi.advanceTimersByTimeAsync(0);
    expect(env.clearLocalData).toHaveBeenCalledTimes(1);
    expect(env.navigate).not.toHaveBeenCalled();
    finish();
    await out;
    expect(env.navigate).toHaveBeenCalledWith('https://kc/logout');
  });

  it('S9 (DEVCR MAJOR-1): a deletion that throws synchronously never blocks the sign-out', async () => {
    await signIn();
    env.clearLocalData.mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    await client.signOut();
    expect(env.navigate).toHaveBeenCalledWith('https://kc/logout');
  });

  it('S9: a sign-out that cannot start (Keycloak unreachable) keeps the local data with the session', async () => {
    await signIn();
    port.signoutUrl.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(client.signOut()).rejects.toThrow();
    expect(env.clearLocalData).not.toHaveBeenCalled();
  });

  it('signOut leaves for Keycloak without announcing "anonymous" first (a guard would start a sign-in that races it)', async () => {
    await signIn();
    const seen: string[] = [];
    client.subscribe(() => seen.push(client.getState().status));
    await client.signOut();
    expect(seen).toEqual([]);
    expect(env.navigate).toHaveBeenCalledTimes(1);
  });

  it('anonymous after restore: getAccessToken is null', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    port.completeSignin.mockRejectedValueOnce(new Error('login_required'));
    await client.restore();
    expect(await client.getAccessToken()).toBeNull();
  });
});

describe('tokens only in memory (R16, #39)', () => {
  it('no token ever reaches localStorage or sessionStorage (sign-in, refresh, re-login)', async () => {
    const issued: string[] = [];
    const record = (set: TokenSet) => {
      issued.push(set.accessToken, set.refreshToken ?? '', set.idToken ?? '');
      return set;
    };
    setup({
      completeSignin: vi.fn(async () => ({ tokens: record(tokens()), returnTo: '/' })),
      refresh: vi.fn(async () => record(tokens())),
    });
    await signIn();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    await client.reauthenticate();
    expect(issued.length).toBeGreaterThanOrEqual(9);
    const stored = [localStorage, sessionStorage].flatMap((store) =>
      Object.keys(store).map((key) => `${key}=${store.getItem(key) ?? ''}`),
    );
    for (const token of issued.filter(Boolean)) expect(stored.join('\n')).not.toContain(token);
  });
});

describe('access token and refresh (R16: refresh before expiry)', () => {
  it('anonymous: no token', async () => {
    client.dismissReauthentication();
    expect(await client.getAccessToken()).toBeNull();
  });

  it('refreshes a minute before expiry on its own, with the refresh token', async () => {
    await signIn();
    const first = await client.getAccessToken();
    await vi.advanceTimersByTimeAsync(3 * MINUTE + 59_000);
    expect(port.refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(port.refresh).toHaveBeenCalledWith(expect.stringMatching(/^refresh-/));
    expect(await client.getAccessToken()).not.toBe(first);
  });

  it('refreshAccessToken refreshes at once even when the token still looks valid (a server called it expired)', async () => {
    await signIn();
    const first = await client.getAccessToken();
    const next = await client.refreshAccessToken();
    expect(port.refresh).toHaveBeenCalledTimes(1);
    expect(next).not.toBe(first);
    expect(await client.getAccessToken()).toBe(next);
  });

  it('a token about to expire is refreshed before use; concurrent callers share one refresh', async () => {
    let release: (set: TokenSet) => void = () => undefined;
    setup({ refresh: vi.fn(() => new Promise<TokenSet>((resolve) => (release = resolve))) });
    await signIn();
    vi.setSystemTime(Date.now() + 4 * MINUTE + 50_000); // 10 s left, timer not run yet
    const a = client.getAccessToken();
    const b = client.getAccessToken();
    await vi.waitFor(() => expect(port.refresh).toHaveBeenCalled());
    const fresh = tokens();
    release(fresh);
    expect(await a).toBe(fresh.accessToken);
    expect(await b).toBe(fresh.accessToken);
    expect(port.refresh).toHaveBeenCalledTimes(1);
  });

  it('a failed refresh (session ended at Keycloak) marks the session expired instead of signing out', async () => {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 1_000);
    expect(client.getState()).toMatchObject({ status: 'expired', user: { id: 'u-1' } });
  });
});

describe('refresh failures (DEVCR-V4 MINOR-2: only invalid_grant ends the session)', () => {
  it('a network error keeps the tokens (still valid) and retries with backoff; the retry succeeds', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    const first = await client.getAccessToken();
    port.refresh.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 1_000); // timer refresh fails
    expect(client.getState().status).toBe('signed-in');
    expect(await client.getAccessToken()).toBe(first);
    expect(port.refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000); // backoff retry
    expect(port.refresh).toHaveBeenCalledTimes(2);
    expect(await client.getAccessToken()).not.toBe(first);
  });

  it('Keycloak down (temporarily_unavailable, 5xx, timeouts) until exp: retries with growing delays, then expired at exp', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    port.refresh.mockRejectedValue(tokenEndpointError('temporarily_unavailable'));
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 1_000);
    const attemptsAfterFirst = port.refresh.mock.calls.length;
    await vi.advanceTimersByTimeAsync(50_000); // 10 s before exp
    expect(client.getState().status).toBe('signed-in');
    const attempts = port.refresh.mock.calls.length - attemptsAfterFirst;
    expect(attempts).toBeGreaterThanOrEqual(3);
    expect(attempts).toBeLessThanOrEqual(6); // 2 + 4 + 8 + 16 + 30 s: backoff, not a loop
    await vi.advanceTimersByTimeAsync(11_000);
    expect(client.getState().status).toBe('expired');
  });

  it('invalid_grant ends the session at once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    port.refresh.mockRejectedValueOnce(tokenEndpointError('invalid_grant'));
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 1_000);
    expect(client.getState().status).toBe('expired');
    expect(port.refresh).toHaveBeenCalledTimes(1);
  });
});

describe('logs carry no secrets (DEVCR-V4 MINOR-1)', () => {
  it('refresh and code-exchange failures log only name, error and error_description', async () => {
    const { inspect } = await import('node:util');
    const calls: unknown[][] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void calls.push(args));
    await signIn();
    port.refresh.mockRejectedValueOnce(tokenEndpointError('invalid_grant', { refresh_token: 'rt-SECRET-1' }));
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 1_000);
    port.completeSignin.mockRejectedValueOnce(
      tokenEndpointError('invalid_grant', { code: 'code-SECRET-2', code_verifier: 'verifier-SECRET-3' }),
    );
    await client.completeSignIn('https://app/sign-in#code=code-SECRET-2&state=s');
    port.completeSignin.mockRejectedValueOnce(
      tokenEndpointError('invalid_client', { code_verifier: 'verifier-SECRET-4' }),
    );
    await client.reauthenticate();
    port.refresh.mockRejectedValueOnce(
      Object.assign(new TypeError('Failed to fetch'), { form: 'refresh_token=rt-SECRET-5' }),
    );
    await signIn();
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 1_000);
    expect(calls.length).toBeGreaterThanOrEqual(4);
    const logged = calls
      .map((args) => args.map((a) => inspect(a, { depth: 6, showHidden: true })).join(' '))
      .join('\n');
    expect(logged).not.toMatch(/SECRET/);
    expect(logged).toContain('invalid_grant');
  });
});

describe('authFetch (R16: Authorization on every request; X-Request-Id)', () => {
  it('adds Authorization and a correlation id, keeps the caller headers', async () => {
    await signIn();
    await client.authFetch('/api/quizzes', { headers: { Accept: 'application/json' } });
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${await client.getAccessToken()}`);
    expect(headers.get('accept')).toBe('application/json');
    expect(headers.get('x-request-id')).toMatch(/^[A-Za-z0-9._-]{1,64}$/);
  });

  it('anonymous: no Authorization header, still a correlation id', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    port.completeSignin.mockRejectedValueOnce(new Error('login_required'));
    await client.restore();
    await client.authFetch('/api/ping');
    const headers = new Headers((fetchMock.mock.calls[0]![1] as RequestInit).headers);
    expect(headers.has('authorization')).toBe(false);
    expect(headers.has('x-request-id')).toBe(true);
  });

  it('#716: a request that fetch could not make is marked as a lost connection', async () => {
    await signIn();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(client.authFetch('/api/quizzes')).rejects.toMatchObject({ network: true });
  });

  it('401 with a token: refresh once and repeat the request', async () => {
    await signIn();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const res = await client.authFetch('/api/quizzes', { method: 'POST', body: '{"a":1}' });
    expect(res.status).toBe(200);
    expect(port.refresh).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authorization(fetchMock.mock.calls[1]!)).not.toBe(authorization(fetchMock.mock.calls[0]!));
    expect((fetchMock.mock.calls[1]![1] as RequestInit).body).toBe('{"a":1}');
  });

  it('session ended: the request waits for re-login in place (no navigation) and is then repeated', async () => {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const pending = client.authFetch('/api/quizzes', { method: 'PUT', body: 'draft' });
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await client.reauthenticate()).toBe(true);
    expect(port.signinUrl).toHaveBeenLastCalledWith({ returnTo: '/', mode: 'popup' });
    await expect(env.popupSignin.mock.calls[0]![0]).resolves.toBe('https://kc/auth?return=/');
    expect(port.completeSignin).toHaveBeenLastCalledWith('https://app/sign-in#code=c2&state=s2');
    expect((await pending).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[1]![1] as RequestInit).body).toBe('draft');
    expect(env.navigate).not.toHaveBeenCalled();
    expect(client.getState().status).toBe('signed-in');
  });

  it('re-login dismissed: the waiting request gets its 401; the user stays expired (dismissed), not anonymous', async () => {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const pending = client.authFetch('/api/quizzes');
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'));
    client.dismissReauthentication();
    expect((await pending).status).toBe(401);
    // DEVCR-V4 MINOR-3: anonymous would make every protected page leave for Keycloak and lose the form.
    expect(client.getState()).toMatchObject({ status: 'expired', dismissed: true, user: { id: 'u-1' } });
    expect(env.navigate).not.toHaveBeenCalled();
  });

  it('after a dismiss, a new request opens the re-login again and waits for it', async () => {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    void client.authFetch('/api/quizzes');
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'));
    client.dismissReauthentication();
    const again = client.authFetch('/api/quizzes', { method: 'PUT', body: 'second try' });
    await vi.waitFor(() =>
      expect(client.getState()).toEqual({ status: 'expired', user: expect.objectContaining({ id: 'u-1' }) }),
    );
    expect(await client.reauthenticate()).toBe(true);
    expect((await again).status).toBe(200);
  });

  it('a request started while expired waits too (no request with a dead token)', async () => {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 1_000);
    const pending = client.authFetch('/api/chapters');
    await vi.advanceTimersByTimeAsync(10);
    expect(fetchMock).not.toHaveBeenCalled();
    await client.reauthenticate();
    expect((await pending).status).toBe(200);
    expect(authorization(fetchMock.mock.calls[0]!)).toMatch(/^Bearer /);
  });

  it('a failed popup (blocked or closed) keeps the session expired and the request waiting', async () => {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    env.popupSignin.mockRejectedValueOnce(new Error('popup closed'));
    await signIn();
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 1_000);
    expect(await client.reauthenticate()).toBe(false);
    expect(client.getState().status).toBe('expired');
  });

  it('site data forbidden while somebody is signed in does not sign them out (#841)', async () => {
    setup();
    await signIn();
    const getter = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    await expect(client.signIn('/models')).rejects.toThrow();
    getter.mockRestore();
    expect(client.getState()).toMatchObject({ status: 'signed-in', user: { id: 'u-1' } });
  });

  it('a different user in the re-login popup does not inherit the waiting requests: they fail, nothing is re-sent', async () => {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const pending = client.authFetch('/api/quizzes', { method: 'PUT', body: 'draft of u-1' });
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'));
    const queued = client.authFetch('/api/chapters/c1', { method: 'PUT', body: 'other draft of u-1' });
    const other = { ...tokens(), accessToken: fakeJwt({ sub: 'u-2', realm_access: { roles: ['teacher'] } }) };
    port.completeSignin.mockResolvedValueOnce({ tokens: other, returnTo: '/' });
    expect(await client.reauthenticate()).toBe(false);
    await expect(pending).rejects.toBeInstanceOf(SessionUserChangedError);
    await expect(queued).rejects.toThrow(SessionUserChangedError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Nothing on this page ever sees the other user: it is left for a new one.
    expect(client.getState()).toMatchObject({ status: 'expired', user: { id: 'u-1' } });
    expect(env.endPage.mock.calls).toEqual([[true]]);
  });

  it('DEVCR-V4 probe: a request in flight under u-1 whose 401 arrives after u-2 signed in is not refreshed or re-sent', async () => {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    const sends: string[] = [];
    let answerUpload: (response: Response) => void = () => undefined;
    fetchMock.mockImplementation(async (_input, init) => {
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      const sub = JSON.parse(atob(auth.split('.')[1]!.replaceAll('-', '+').replaceAll('_', '/'))).sub as string;
      sends.push(sub);
      if (init?.method === 'PUT') return new Promise<Response>((resolve) => (answerUpload = resolve));
      return new Response(null, { status: 401 });
    });
    const upload = client.authFetch('/api/models/m1', { method: 'PUT', body: 'model of u-1' });
    await vi.waitFor(() => expect(sends).toEqual(['u-1']));
    // A parallel request ends the session; u-2 signs in through the popup.
    void client.authFetch('/api/chapters').catch(() => undefined);
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'));
    const other = { ...tokens(), accessToken: fakeJwt({ sub: 'u-2', realm_access: { roles: ['teacher'] } }) };
    port.completeSignin.mockResolvedValueOnce({ tokens: other, returnTo: '/' });
    port.refresh.mockResolvedValue({ ...tokens(), accessToken: fakeJwt({ sub: 'u-2', realm_access: { roles: [] } }) });
    await client.reauthenticate();
    expect(env.endPage.mock.calls).toEqual([[true]]);
    answerUpload(new Response(null, { status: 401 }));
    await expect(upload).rejects.toBeInstanceOf(SessionUserChangedError);
    expect(sends.filter((s) => s === 'u-2')).toEqual([]);
    expect(port.refresh).toHaveBeenCalledTimes(1); // only u-1's refused refresh
  });

  it('a re-login as the same user re-sends the queued request', async () => {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const pending = client.authFetch('/api/quizzes', { method: 'PUT', body: 'draft' });
    await vi.waitFor(() => expect(client.getState().status).toBe('expired'));
    expect(await client.reauthenticate()).toBe(true);
    expect((await pending).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('another person signs in', () => {
  const other = () => ({ ...tokens(), accessToken: fakeJwt({ sub: 'u-2', realm_access: { roles: ['student'] } }) });

  async function expired() {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await signIn();
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 1_000);
    expect(client.getState().status).toBe('expired');
  }

  it('in the re-login: the page is told to start over, subscribers never see them, nothing more is sent', async () => {
    await expired();
    const seen: string[] = [];
    client.subscribe(() => {
      const state = client.getState();
      if ('user' in state) seen.push(state.user.id);
    });
    port.completeSignin.mockResolvedValueOnce({ tokens: other(), returnTo: '/' });
    expect(await client.reauthenticate()).toBe(false);
    expect(env.endPage.mock.calls).toEqual([[true]]);
    expect(seen).toEqual([]);
    expect(await client.getAccessToken()).toBeNull();
    await expect(client.authFetch('/api/quizzes')).rejects.toBeInstanceOf(SessionUserChangedError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('the same person signs in again: nothing starts over', async () => {
    await expired();
    expect(await client.reauthenticate()).toBe(true);
    expect(env.endPage).not.toHaveBeenCalled();
  });

  it('in another tab: this one starts over and sends nothing more, also while its own token is still valid', async () => {
    await signIn();
    signedInElsewhere('u-2');
    expect(env.endPage.mock.calls).toEqual([[true]]);
    await expect(client.authFetch('/api/quizzes')).rejects.toBeInstanceOf(SessionUserChangedError);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await client.getAccessToken()).toBeNull();
  });

  it('the same person signing in elsewhere, or anyone while nobody is signed in here, changes nothing', async () => {
    signedInElsewhere('u-2');
    await signIn();
    signedInElsewhere('u-1');
    expect(env.endPage).not.toHaveBeenCalled();
    expect((await client.authFetch('/api/quizzes')).status).toBe(200);
  });

  it('a sign-in is told to the other tabs, a token refresh is not', async () => {
    await signIn();
    expect(env.announce.mock.calls).toEqual([['u-1']]);
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 1_000);
    expect(port.refresh).toHaveBeenCalled();
    expect(env.announce).toHaveBeenCalledTimes(1);
  });

  it('a second sign-out while the first is still asking Keycloak does nothing of its own', async () => {
    await signIn();
    let answer: (url: string) => void = () => undefined;
    port.signoutUrl.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const first = client.signOut();
    const second = client.signOut();
    await vi.advanceTimersByTimeAsync(0);
    answer('https://kc/logout');
    await Promise.all([first, second]);
    expect(port.signoutUrl).toHaveBeenCalledTimes(1);
    expect(env.navigate).toHaveBeenCalledTimes(1);
    expect(env.clearLocalData).toHaveBeenCalledTimes(1);
  });

  it('after a completed sign-out another press does nothing: the page is on its way', async () => {
    await signIn();
    expect(await client.signOut()).toBe(true);
    await client.signOut();
    expect(port.signoutUrl).toHaveBeenCalledTimes(1);
    expect(env.endPage).toHaveBeenCalledTimes(1);
    expect(env.navigate).toHaveBeenCalledTimes(1);
  });

  it('the caller is asked once more right before anything is dropped, and "no" leaves everything', async () => {
    await signIn();
    const before = await client.getAccessToken();
    const stillWanted = vi.fn(async () => false);
    expect(await client.signOut(stillWanted)).toBe(false);
    expect(stillWanted).toHaveBeenCalledTimes(1);
    expect(env.clearLocalData).not.toHaveBeenCalled();
    expect(env.endPage).not.toHaveBeenCalled();
    expect(env.navigate).not.toHaveBeenCalled();
    expect(await client.getAccessToken()).toBe(before);
    expect(await client.signOut(async () => true)).toBe(true);
    expect(env.navigate).toHaveBeenCalledTimes(1);
  });

  it('a sign-out that failed can be tried again', async () => {
    await signIn();
    port.signoutUrl.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(client.signOut()).rejects.toThrow();
    await client.signOut();
    expect(env.navigate).toHaveBeenCalledTimes(1);
  });

  it('another person took the page while Keycloak was asked: nothing of theirs is deleted', async () => {
    await signIn();
    let answer: (url: string) => void = () => undefined;
    port.signoutUrl.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const out = client.signOut();
    await vi.advanceTimersByTimeAsync(0);
    signedInElsewhere('u-2');
    answer('https://kc/logout');
    await out;
    expect(env.clearLocalData).not.toHaveBeenCalled();
    expect(env.navigate).not.toHaveBeenCalled();
    expect(env.endPage.mock.calls).toEqual([[true]]);
  });

  it('another person took the page while the second question was open: nothing of theirs is deleted', async () => {
    await signIn();
    let answer: (yes: boolean) => void = () => undefined;
    const out = client.signOut(() => new Promise<boolean>((resolve) => (answer = resolve)));
    await vi.advanceTimersByTimeAsync(0);
    signedInElsewhere('u-2');
    answer(true);
    expect(await out).toBe(false);
    expect(env.clearLocalData).not.toHaveBeenCalled();
    expect(env.navigate).not.toHaveBeenCalled();
    expect(env.endPage.mock.calls).toEqual([[true]]);
  });

  it.each([
    [10_000, 1],
    [10_001, 2],
  ])('the second question answered after %i ms: Keycloak asked %i time(s) in all', async (ms, times) => {
    await signIn();
    const stillWanted = vi.fn(async () => {
      vi.setSystemTime(Date.now() + ms);
      return true;
    });
    expect(await client.signOut(stillWanted)).toBe(true);
    expect(port.signoutUrl).toHaveBeenCalledTimes(times);
    expect(stillWanted).toHaveBeenCalledTimes(1);
    expect(env.navigate).toHaveBeenCalledTimes(1);
  });

  it('Keycloak gone while the second question stood open: nothing is dropped', async () => {
    await signIn();
    port.signoutUrl.mockResolvedValueOnce('https://kc/logout').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const later = async () => {
      vi.setSystemTime(Date.now() + 60_000);
      return true;
    };
    await expect(client.signOut(later)).rejects.toThrow('Failed to fetch');
    expect(env.clearLocalData).not.toHaveBeenCalled();
    expect(env.endPage).not.toHaveBeenCalled();
    expect(env.navigate).not.toHaveBeenCalled();
    expect(await client.getAccessToken()).not.toBeNull();
  });

  it('signing out says that this page is over', async () => {
    await signIn();
    await client.signOut();
    // With the address it leaves for, to offer it again should the page stay.
    expect(env.endPage.mock.calls).toEqual([[false, undefined, 'https://kc/logout']]);
  });

  it('in the re-login: the other tabs are told at once, before this page is replaced', async () => {
    await expired();
    env.announce.mockClear();
    port.completeSignin.mockResolvedValueOnce({ tokens: other(), returnTo: '/' });
    await client.reauthenticate();
    expect(env.announce.mock.calls).toEqual([['u-2']]);
    expect(env.announce.mock.invocationCallOrder[0]!).toBeLessThan(env.endPage.mock.invocationCallOrder[0]!);
  });

  it('nothing of the session is left when the page is told to end, and it is told once', async () => {
    await signIn();
    let token: Promise<string | null> | undefined;
    env.endPage.mockImplementationOnce(() => {
      token = client.getAccessToken();
      signedInElsewhere('u-3');
    });
    signedInElsewhere('u-2');
    expect(await token).toBeNull();
    expect(env.endPage).toHaveBeenCalledTimes(1);
  });

  it('the refresh of the left session is not due any more', async () => {
    await signIn();
    expect(vi.getTimerCount()).toBe(1);
    signedInElsewhere('u-2');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('AUTH-027: signing out ends the other tabs', () => {
  /** Where Keycloak sends the browser once it has ended the session. */
  const BACK = 'https://app/?state=signed-out';
  const signedOutElsewhere = (at: number = Date.now()) => signedInElsewhere('u-1', at);

  it('the other tabs hear of it once Keycloak is back from ending the session, not before', async () => {
    await signIn();
    env.announce.mockClear();
    const clicked = Date.now();
    await client.signOut();
    expect(env.announce).not.toHaveBeenCalled();
    env.clearLocalData.mockClear();
    vi.advanceTimersByTime(MINUTE);

    expect(client.finishSignOut(BACK)).toBe(true);
    expect(env.announce.mock.calls).toEqual([['u-1', clicked]]);
    // Whatever a tab wrote while the browser was away.
    await vi.waitFor(() => expect(env.clearLocalData).toHaveBeenCalledTimes(1));
    expect(client.finishSignOut(BACK)).toBe(false);
    expect(env.announce).toHaveBeenCalledTimes(1);
  });

  describe('nothing is deleted when the sign-out may be long past: somebody may have signed in since', () => {
    const late: [string, () => void][] = [
      ['more than a minute later', () => vi.advanceTimersByTime(MINUTE + 1)],
      ['with the clock set back meanwhile', () => vi.setSystemTime(Date.now() - 1_000)],
      ['with no time in the note', () => sessionStorage.setItem('mish.signed-out', 'u-1')],
      ['with a broken time in the note', () => sessionStorage.setItem('mish.signed-out', 'soon u-1')],
    ];

    it.each(late)('back %s: the other tabs still hear of it', async (_name, happens) => {
      await signIn();
      env.announce.mockClear();
      await client.signOut();
      env.clearLocalData.mockClear();
      happens();

      expect(client.finishSignOut(BACK)).toBe(true);
      expect(env.announce.mock.calls.map(([userId]) => userId)).toEqual(['u-1']);
      await Promise.resolve();
      await Promise.resolve();
      expect(env.clearLocalData).not.toHaveBeenCalled();
      // The receiving tabs get a time that they, too, take as old.
      const at = env.announce.mock.calls[0]![1]!;
      expect(Date.now() - at >= 0 && Date.now() - at <= MINUTE).toBe(false);
    });

    it.each([
      ['late', () => Date.now() - MINUTE - 1],
      ['from a clock ahead of this one', () => Date.now() + 1_000],
      ['without a time', () => Number.NaN],
    ])('a tab that hears of it %s ends, and deletes nothing', async (_name, at) => {
      await signIn();
      signedOutElsewhere(at());
      expect(env.endPage).toHaveBeenCalledTimes(1);
      const [otherUser, forget] = env.endPage.mock.calls[0]!;
      expect(otherUser).toBe(false);
      await forget!();
      expect(env.clearLocalData).not.toHaveBeenCalled();
      await expect(client.authFetch('/api/quizzes')).rejects.toBeInstanceOf(SessionUserChangedError);
    });
  });

  it('a load that is not Keycloak’s way back says nothing, and neither does a later one', async () => {
    await signIn();
    env.announce.mockClear();
    await client.signOut();
    env.clearLocalData.mockClear();
    expect(client.finishSignOut('https://app/')).toBe(false);
    expect(client.finishSignOut(BACK)).toBe(false);
    expect(env.announce).not.toHaveBeenCalled();
    expect(env.clearLocalData).not.toHaveBeenCalled();
  });

  it('a link that only looks like the way back says nothing', async () => {
    await signIn();
    env.announce.mockClear();
    expect(client.finishSignOut(BACK)).toBe(false);
    expect(env.announce).not.toHaveBeenCalled();
    expect(env.clearLocalData).not.toHaveBeenCalled();
  });

  it('a sign-out that cannot start leaves nothing to announce', async () => {
    await signIn();
    env.announce.mockClear();
    port.signoutUrl.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(client.signOut()).rejects.toThrow();
    expect(client.finishSignOut(BACK)).toBe(false);
    expect(env.announce).not.toHaveBeenCalled();
  });

  it('this tab is over: it is told to forget what it kept, and sends nothing more', async () => {
    await signIn();
    signedOutElsewhere();
    expect(env.endPage).toHaveBeenCalledTimes(1);
    const [otherUser, forget] = env.endPage.mock.calls[0]!;
    expect(otherUser).toBe(false);
    env.clearLocalData.mockRejectedValueOnce(new Error('quota'));
    await expect(forget!()).resolves.toBeUndefined();
    expect(env.clearLocalData).toHaveBeenCalledTimes(1);
    expect(await client.getAccessToken()).toBeNull();
    await expect(client.authFetch('/api/quizzes')).rejects.toBeInstanceOf(SessionUserChangedError);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    // Not anonymous: a protected page would start a sign-in of its own.
    expect(client.getState().status).toBe('signed-in');
    signedOutElsewhere();
    expect(env.endPage).toHaveBeenCalledTimes(1);
  });

  it('an expired tab of the same person is over too, and its waiting requests are not sent', async () => {
    await signIn();
    port.refresh.mockRejectedValueOnce(tokenEndpointError('invalid_grant'));
    await client.refreshAccessToken();
    const waiting = client.authFetch('/api/quizzes');
    const refused = expect(waiting).rejects.toBeInstanceOf(SessionUserChangedError);
    signedOutElsewhere();
    await refused;
    expect(env.endPage).toHaveBeenCalledTimes(1);
  });

  it('another person’s tab and an anonymous one stay', async () => {
    port.completeSignin.mockRejectedValueOnce(new Error('login_required'));
    await client.restore();
    signedOutElsewhere();
    expect(env.endPage).not.toHaveBeenCalled();
    await signIn();
    signedInElsewhere('u-2', Date.now());
    expect(env.endPage).not.toHaveBeenCalled();
    expect((await client.authFetch('/api/quizzes')).status).toBe(200);
  });

  it('a tab still restoring the session that was signed out ends up anonymous', async () => {
    env.silentSignin.mockImplementationOnce(async () => {
      signedOutElsewhere();
      return 'https://app/auth-callback.html#code=c9&state=s9';
    });
    await client.restore();
    expect(client.getState()).toEqual({ status: 'anonymous' });
    expect(env.endPage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('a session that only ends by itself ends no page and deletes nothing', () => {
    const nothingEnded = () => {
      expect(env.endPage).not.toHaveBeenCalled();
      expect(env.clearLocalData).not.toHaveBeenCalled();
      expect(env.announce.mock.calls.filter(([, signedOutAt]) => signedOutAt !== undefined)).toEqual([]);
      expect(client.finishSignOut(BACK)).toBe(false);
    };

    it('the refresh is refused, the dialog is dismissed, the same person signs in again', async () => {
      await signIn();
      port.refresh.mockRejectedValueOnce(tokenEndpointError('invalid_grant'));
      await client.refreshAccessToken();
      expect(client.getState().status).toBe('expired');
      client.dismissReauthentication();
      expect(await client.reauthenticate()).toBe(true);
      nothingEnded();
    });

    it('Keycloak stays unreachable until the token expires', async () => {
      await signIn();
      port.refresh.mockRejectedValue(new TypeError('Failed to fetch'));
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      expect(client.getState().status).toBe('expired');
      nothingEnded();
    });

    it('the client is disposed with the tab', async () => {
      await signIn();
      client.dispose();
      nothingEnded();
    });
  });
});

describe('the sign-in service does not answer', () => {
  const down = () => vi.fn(async () => Promise.reject(new SignInServiceError()));
  beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => undefined));

  it('at start-up: anonymous, and the state says that signing in does not work', async () => {
    setup({ signinUrl: down() });
    await client.restore();
    expect(client.getState()).toEqual({ status: 'anonymous', unavailable: true });
  });

  it('a person who is signed out is only anonymous', async () => {
    setup();
    port.completeSignin.mockRejectedValue(new Error('login_required'));
    await client.restore();
    expect(client.getState()).toEqual({ status: 'anonymous' });
  });

  it('a re-login says so, and not when only the window failed', async () => {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    await signIn();
    env.popupSignin.mockImplementation(async (url) => url);
    const said = vi.fn();
    port.signinUrl.mockRejectedValueOnce(new SignInServiceError());
    expect(await client.reauthenticate(said)).toBe(false);
    expect(said).toHaveBeenCalledTimes(1);
    env.popupSignin.mockRejectedValueOnce(new Error('popup blocked'));
    expect(await client.reauthenticate(said)).toBe(false);
    expect(said).toHaveBeenCalledTimes(1);
  });

  it('the sign-in button of a page goes to /sign-in, which says so, as the header’s link does', async () => {
    setup({ signinUrl: down() });
    await client.signInFromPage('/models?page=2');
    expect(env.navigate).toHaveBeenCalledWith('/sign-in?return=%2Fmodels%3Fpage%3D2');
  });

  it('and to Keycloak when it answers', async () => {
    setup();
    await client.signInFromPage('/models');
    expect(env.navigate.mock.calls).toEqual([['https://kc/auth?return=/models']]);
  });
});

describe('signing in while the service fails or returns', () => {
  beforeEach(() => vi.spyOn(console, 'warn').mockImplementation(() => undefined));
  const outage = { status: 'anonymous', unavailable: true };

  it('the window is asked for within the click, before the address is known', async () => {
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    await signIn();
    const done = client.reauthenticate();
    expect(env.popupSignin).toHaveBeenCalledTimes(1);
    await done;
  });

  it('a return from the login whose code cannot be exchanged says it, and so does the restore after it', async () => {
    setup();
    port.completeSignin.mockRejectedValueOnce(new SignInServiceError());
    await client.completeSignIn('https://app/sign-in#code=c&state=s');
    expect(client.getState()).toEqual(outage);
    port.completeSignin.mockRejectedValueOnce(new SignInServiceError());
    await client.restore();
    expect(client.getState()).toEqual(outage);
  });

  it('asked again once the service answers, the outage is over', async () => {
    setup({ signinUrl: vi.fn(async () => Promise.reject(new SignInServiceError())) });
    await client.restore();
    port.signinUrl.mockResolvedValue('https://kc/auth');
    port.completeSignin.mockRejectedValue(new Error('login_required'));
    await client.restore();
    expect(client.getState()).toEqual({ status: 'anonymous' });
  });

  it('the page’s sign-in keeps the way back to this origin only', async () => {
    setup({ signinUrl: vi.fn(async () => Promise.reject(new SignInServiceError())) });
    await client.signInFromPage('https://evil.example/x');
    expect(env.navigate).toHaveBeenCalledWith('/sign-in?return=%2F');
  });
});

describe('a re-login whose code cannot be exchanged', () => {
  it('says that signing in does not work, once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    setup({ refresh: vi.fn(async () => Promise.reject(tokenEndpointError('invalid_grant'))) });
    await signIn();
    const said = vi.fn();
    port.completeSignin.mockRejectedValueOnce(new SignInServiceError());
    expect(await client.reauthenticate(said)).toBe(false);
    expect(said).toHaveBeenCalledTimes(1);
  });
});
