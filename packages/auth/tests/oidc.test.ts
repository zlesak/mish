import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOidcPort } from '../src/oidc';
import { SignInServiceError } from '../src/session';
import { fakeJwt } from './fake-jwt';

const origin = 'https://app.test';
const authority = `${origin}/auth/realms/mish`;
const metadata = {
  issuer: authority,
  authorization_endpoint: `${authority}/protocol/openid-connect/auth`,
  token_endpoint: `${authority}/protocol/openid-connect/token`,
  end_session_endpoint: `${authority}/protocol/openid-connect/logout`,
  jwks_uri: `${authority}/protocol/openid-connect/certs`,
};

let tokenRequests: URLSearchParams[];

function keycloak() {
  tokenRequests = [];
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/.well-known/openid-configuration')) return Response.json(metadata);
    if (url === metadata.token_endpoint) {
      tokenRequests.push(new URLSearchParams(String(init?.body)));
      const now = Math.floor(Date.now() / 1000);
      const claims = { iss: authority, aud: 'mish-spa', sub: 'u-1', iat: now, exp: now + 300 };
      return Response.json({
        access_token: fakeJwt({ ...claims, realm_access: { roles: ['student'] }, n: tokenRequests.length }),
        refresh_token: `rt-${tokenRequests.length}`,
        id_token: fakeJwt(claims),
        token_type: 'Bearer',
        expires_in: 300,
      });
    }
    return new Response(null, { status: 404 });
  });
}

const port = () =>
  createOidcPort({
    authority,
    clientId: 'mish-spa',
    origin,
    callbackPath: '/sign-in',
    framePath: '/auth-callback.html',
  });

beforeEach(() => vi.stubGlobal('fetch', keycloak()));
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

describe('OIDC port (oidc-client-ts OidcClient, R16)', () => {
  it('authorization code + PKCE S256 for the public client; full-page sign-in returns to /sign-in', async () => {
    const url = new URL(await port().signinUrl({ returnTo: '/models', mode: 'redirect' }));
    expect(url.origin + url.pathname).toBe(metadata.authorization_endpoint);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('mish-spa');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    expect(url.searchParams.get('redirect_uri')).toBe(`${origin}/sign-in`);
    expect(url.searchParams.has('prompt')).toBe(false);
    // DEVCR-V4 NIT 1: the code comes back in the fragment, so it is never in nginx's access log or a Referer.
    expect(url.searchParams.get('response_mode')).toBe('fragment');
  });

  it.each(['redirect', 'popup'] as const)(
    'the sign-in page of a %s is asked for in the app’s language',
    async (mode) => {
      let language = 'en';
      const p = createOidcPort({
        authority,
        clientId: 'mish-spa',
        origin,
        callbackPath: '/sign-in',
        framePath: '/auth-callback.html',
        language: () => language,
      });
      const asked = async () => new URL(await p.signinUrl({ returnTo: '/', mode })).searchParams.get('ui_locales');
      expect(await asked()).toBe('en');
      // Read at each sign-in: the person may have switched since.
      language = 'cs';
      expect(await asked()).toBe('cs');
    },
  );

  it('silent restore asks prompt=none and comes back to the static callback page; the popup too, without prompt', async () => {
    const silent = new URL(await port().signinUrl({ returnTo: '/', mode: 'silent' }));
    expect(silent.searchParams.get('prompt')).toBe('none');
    expect(silent.searchParams.get('redirect_uri')).toBe(`${origin}/auth-callback.html`);
    const popup = new URL(await port().signinUrl({ returnTo: '/', mode: 'popup' }));
    expect(popup.searchParams.has('prompt')).toBe(false);
    expect(popup.searchParams.get('redirect_uri')).toBe(`${origin}/auth-callback.html`);
  });

  it('the callback exchanges the code with the PKCE verifier, returns tokens and returnTo, and leaves no state behind', async () => {
    const p = port();
    const request = new URL(await p.signinUrl({ returnTo: '/models/new', mode: 'redirect' }));
    const state = request.searchParams.get('state')!;
    // The PKCE state lives in this tab's sessionStorage until the callback, never in localStorage.
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(1);
    const { tokens, returnTo } = await p.completeSignin(`${origin}/sign-in#code=abc&state=${state}`);
    expect(returnTo).toBe('/models/new');
    expect(tokens.refreshToken).toBe('rt-1');
    expect(tokens.expiresAt).toBeGreaterThan(Date.now());
    expect(tokenRequests[0]!.get('grant_type')).toBe('authorization_code');
    expect(tokenRequests[0]!.get('code_verifier')).toMatch(/^[\w-]{43,}$/);
    expect(sessionStorage.length).toBe(0);
  });

  it('login_required from a silent restore is an error (→ anonymous), no token request', async () => {
    const p = port();
    const state = new URL(await p.signinUrl({ returnTo: '/', mode: 'silent' })).searchParams.get('state')!;
    await expect(p.completeSignin(`${origin}/auth-callback.html#error=login_required&state=${state}`)).rejects.toThrow(
      /login_required/,
    );
    expect(tokenRequests).toEqual([]);
  });

  it('a callback whose state this tab never issued is refused', async () => {
    await expect(port().completeSignin(`${origin}/sign-in#code=abc&state=forged`)).rejects.toThrow();
    expect(tokenRequests).toEqual([]);
  });

  it('refresh uses the refresh token grant', async () => {
    const p = port();
    const state = new URL(await p.signinUrl({ returnTo: '/', mode: 'redirect' })).searchParams.get('state')!;
    await p.completeSignin(`${origin}/sign-in#code=abc&state=${state}`);
    const next = await p.refresh('rt-1');
    expect(tokenRequests[1]!.get('grant_type')).toBe('refresh_token');
    expect(tokenRequests[1]!.get('refresh_token')).toBe('rt-1');
    expect(next.refreshToken).toBe('rt-2');
  });

  it('a token response without expires_in does not give an already-expired token (no refresh loop)', async () => {
    const keycloakWithoutExpiry = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await keycloak()(input, init);
      if (String(input) !== metadata.token_endpoint) return res;
      const body = (await res.json()) as Record<string, unknown>;
      delete body['expires_in'];
      return Response.json(body);
    });
    vi.stubGlobal('fetch', keycloakWithoutExpiry);
    const p = port();
    const state = new URL(await p.signinUrl({ returnTo: '/', mode: 'redirect' })).searchParams.get('state')!;
    const { tokens } = await p.completeSignin(`${origin}/sign-in#code=abc&state=${state}`);
    expect(tokens.expiresAt).toBeGreaterThan(Date.now() + 60_000);
  });

  it('clearStaleState removes PKCE state of abandoned sign-ins (older than 15 minutes)', async () => {
    const p = port();
    await p.signinUrl({ returnTo: '/', mode: 'silent' });
    expect(sessionStorage.length).toBe(1);
    await p.clearStaleState();
    expect(sessionStorage.length).toBe(1); // still fresh
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 16 * 60_000);
    await p.clearStaleState();
    expect(sessionStorage.length).toBe(0);
  });

  it('sign-out goes to the end-session endpoint with the id token and back to the home page', async () => {
    const url = new URL(await port().signoutUrl('id-token'));
    expect(url.origin + url.pathname).toBe(metadata.end_session_endpoint);
    expect(url.searchParams.get('id_token_hint')).toBe('id-token');
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe(`${origin}/`);
    // Keycloak adds it to the way back only once it has ended the session.
    expect(url.searchParams.get('state')).toBe('signed-out');
  });

  // Keycloak's metadata is read once and kept, so the URL can be built while Keycloak cannot be reached.
  describe('sign-out asks for Keycloak first', () => {
    async function ready(answer: (init?: RequestInit) => Promise<Response>) {
      const p = port();
      await p.signoutUrl('id-token');
      const fetchNow = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => answer(init));
      vi.stubGlobal('fetch', fetchNow);
      return { p, fetchNow };
    }

    it('one request past every cache, without credentials', async () => {
      const { p, fetchNow } = await ready(async () => Response.json(metadata));
      await p.signoutUrl('id-token');
      expect(fetchNow).toHaveBeenCalledExactlyOnceWith(
        `${authority}/.well-known/openid-configuration`,
        expect.objectContaining({ cache: 'no-store', credentials: 'omit' }),
      );
    });

    it('no connection: rejects', async () => {
      const { p } = await ready(async () => Promise.reject(new TypeError('Failed to fetch')));
      await expect(p.signoutUrl('id-token')).rejects.toThrow('Failed to fetch');
    });

    it('a gateway error instead of Keycloak: rejects', async () => {
      const { p } = await ready(async () => new Response(null, { status: 502 }));
      await expect(p.signoutUrl('id-token')).rejects.toThrow('502');
    });

    it('no answer within five seconds: rejects', async () => {
      const { p } = await ready(
        (init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          }),
      );
      vi.useFakeTimers();
      try {
        const out = p.signoutUrl('id-token');
        const rejected = expect(out).rejects.toThrow('aborted');
        await vi.advanceTimersByTimeAsync(5_000);
        await rejected;
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('the sign-in service does not answer', () => {
  it.each(['redirect', 'silent', 'popup'] as const)('no %s address is handed out', async (mode) => {
    vi.stubGlobal('fetch', async () => new Response('Bad Gateway', { status: 502 }));
    await expect(port().signinUrl({ returnTo: '/', mode })).rejects.toBeInstanceOf(SignInServiceError);
  });

  it('nor one when it says nothing for five seconds', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))),
    );
    const refused = expect(port().signinUrl({ returnTo: '/', mode: 'silent' })).rejects.toBeInstanceOf(
      SignInServiceError,
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await refused;
    vi.useRealTimers();
  });
});

describe('a sign-in service that answers with something else', () => {
  it.each([
    ['a page', () => new Response('<title>Maintenance</title>', { headers: { 'content-type': 'text/html' } })],
    ['another document', () => Response.json({ flags: {} })],
    ['a document without its endpoints', () => Response.json({ issuer: authority })],
  ])('%s with 200 hands out no address', async (_, answer) => {
    vi.stubGlobal('fetch', async () => answer());
    await expect(port().signinUrl({ returnTo: '/', mode: 'popup' })).rejects.toBeInstanceOf(SignInServiceError);
  });

  it('one request for the document on the first sign-in address, a fresh one before every next', async () => {
    const fetch = keycloak();
    vi.stubGlobal('fetch', fetch);
    const documents = () => fetch.mock.calls.filter(([input]) => String(input).includes('openid-configuration')).length;
    const p = port();
    await p.clearStaleState();
    const state = new URL(await p.signinUrl({ returnTo: '/', mode: 'silent' })).searchParams.get('state')!;
    await p.completeSignin(`${origin}/auth-callback.html#code=abc&state=${state}`);
    expect(documents()).toBe(1);
    await p.signinUrl({ returnTo: '/', mode: 'popup' });
    expect(documents()).toBe(2);
  });

  it.each([
    ['nothing', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['502', async () => new Response('Bad Gateway', { status: 502 })],
  ])('a code exchange that gets %s is the service not working', async (_, token) => {
    const ok = keycloak();
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === metadata.token_endpoint ? token() : ok(input, init),
    );
    const p = port();
    const state = new URL(await p.signinUrl({ returnTo: '/', mode: 'redirect' })).searchParams.get('state')!;
    await expect(p.completeSignin(`${origin}/sign-in#code=abc&state=${state}`)).rejects.toBeInstanceOf(
      SignInServiceError,
    );
  });

  it('a refused code or an unknown state is not', async () => {
    const ok = keycloak();
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === metadata.token_endpoint
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : ok(input, init),
    );
    const p = port();
    const state = new URL(await p.signinUrl({ returnTo: '/', mode: 'redirect' })).searchParams.get('state')!;
    for (const url of [`${origin}/sign-in#code=abc&state=${state}`, `${origin}/sign-in#code=abc&state=forged`])
      await expect(p.completeSignin(url)).rejects.not.toBeInstanceOf(SignInServiceError);
  });
});

describe('a token request that gets no answer', () => {
  /** Keycloak whose token endpoint keeps silent from now on. */
  async function silentExchange() {
    const ok = keycloak();
    let silent = false;
    const unanswered = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      silent && String(input) === metadata.token_endpoint ? unanswered() : ok(input, init),
    );
    const p = port();
    const state = new URL(await p.signinUrl({ returnTo: '/', mode: 'popup' })).searchParams.get('state')!;
    const url = `${origin}/auth-callback.html#code=abc&state=${state}`;
    return { p, url, unanswered, silence: () => (silent = true) };
  }
  afterEach(() => vi.useRealTimers());

  it('the exchange of a code ends after ten seconds', async () => {
    const { p, url, silence, unanswered } = await silentExchange();
    silence();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const done = expect(p.completeSignin(url)).rejects.toBeInstanceOf(SignInServiceError);
    // The limit is set by the time the request goes.
    await vi.waitFor(() => expect(unanswered).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(10_000);
    await done;
  });

  it('the start-up and the way back from Keycloak wait thirty', async () => {
    const { p, url, silence, unanswered } = await silentExchange();
    silence();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let settled = false;
    const done = p.completeSignin(url, { patient: true }).finally(() => (settled = true));
    const failed = expect(done).rejects.toBeInstanceOf(SignInServiceError);
    await vi.waitFor(() => expect(unanswered).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(20_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    await failed;
  });

  it('a code exchange that fails says where the person was going', async () => {
    const ok = keycloak();
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === metadata.token_endpoint ? Promise.resolve(new Response('', { status: 502 })) : ok(input, init),
    );
    const p = port();
    const state = new URL(await p.signinUrl({ returnTo: '/models/new', mode: 'redirect' })).searchParams.get('state')!;
    const failed = p.completeSignin(`${origin}/sign-in#code=abc&state=${state}`);
    await expect(failed).rejects.toMatchObject({ name: 'SignInServiceError', returnTo: '/models/new' });
  });

  // A limit would fail every try on a slow line, and the session would end at the token's expiry.
  it('a refresh has no such limit', async () => {
    const { p, url, silence } = await silentExchange();
    await p.completeSignin(url);
    silence();
    vi.useFakeTimers();
    let settled = false;
    void p.refresh('rt-1').finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
  });
});
