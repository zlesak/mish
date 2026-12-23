// The sign-in session of the page (ADR 0004 R16): tokens live only in this closure, never in Web Storage, a cookie or
// the URL. The OIDC protocol (PKCE, token endpoint) sits behind `OidcPort` (oidc-client-ts in ./oidc). After a page
// load the session is restored from Keycloak's SSO session without leaving the page (prompt=none in a hidden frame).
import { describeError, isGrantRefused } from './log';
import { safeReturnTo } from './return-to';
import { userOf, type AuthUser } from './token';

export interface TokenSet {
  readonly accessToken: string;
  readonly refreshToken?: string;
  readonly idToken?: string;
  /** Epoch milliseconds. */
  readonly expiresAt: number;
}

/** The OIDC protocol steps the session needs (implemented with oidc-client-ts in ./oidc). */
export interface OidcPort {
  /** Authorization request URL (code + PKCE S256); the PKCE state is kept for the callback, not the tokens. */
  signinUrl(args: { returnTo: string; mode: SigninMode }): Promise<string>;
  /** Exchanges the callback URL's code for tokens. */
  completeSignin(url: string): Promise<{ tokens: TokenSet; returnTo: string }>;
  refresh(refreshToken: string): Promise<TokenSet>;
  signoutUrl(idToken: string | undefined): Promise<string>;
  /** Removes PKCE state of sign-ins that never came back (older than 15 minutes). */
  clearStaleState(): Promise<void>;
}

/**
 * A request of a page that another user signed in on (the re-login, or another tab): it is never sent (or re-sent),
 * least of all with the other user's token (DEVCR-V4 MAJOR-2).
 */
export class SessionUserChangedError extends Error {
  constructor() {
    super('the request was made by a user who is no longer signed in on this page; it was not sent again');
    this.name = 'SessionUserChangedError';
  }
}

/** redirect = the whole page goes to Keycloak; popup = re-login window; silent = prompt=none in a hidden frame. */
export type SigninMode = 'redirect' | 'popup' | 'silent';

export type AuthState =
  /** Start-up: asking Keycloak whether the browser still has a session. */
  | { readonly status: 'restoring' }
  | { readonly status: 'anonymous' }
  | { readonly status: 'signed-in'; readonly user: AuthUser }
  /**
   * Keycloak ended the session (refresh refused): requests wait until the user signs in again in place. `dismissed`:
   * the user closed the re-login dialog; the page stays (no redirect, the form keeps its content) and offers the
   * re-login inline; the next request opens the dialog again.
   */
  | { readonly status: 'expired'; readonly user: AuthUser; readonly dismissed?: boolean };

export interface AuthClientOptions {
  loadPort: () => Promise<OidcPort>;
  /** Full-page navigation (sign-in, sign-out). */
  navigate: (url: string) => void;
  /** Re-login without leaving the page: opens the authorization URL in a popup, resolves with its callback URL. */
  popupSignin: (url: string) => Promise<string>;
  /** Session restore: loads the prompt=none authorization URL in a hidden frame, resolves with its callback URL. */
  silentSignin: (url: string) => Promise<string>;
  /** This app's origin (returnTo must stay on it). */
  origin: string;
  /** Deletes the user's data kept in the browser (local-data.ts); awaited by signOut, must not reject or hang. */
  clearLocalData?: () => Promise<void>;
  /**
   * The page is over for its user: they sign out, or another person signed in (`otherUser`) and the page must be
   * replaced. Its subscribers never see the new user.
   */
  endPage?: (otherUser: boolean) => void;
}

export interface AuthClient {
  getState(): AuthState;
  /** `join` tells the other tabs who signs in here (its result) and calls `heard` with who signs in there. */
  joinOtherTabs(join: (heard: (userId: string) => void) => (userId: string) => void): void;
  /** Start-up: signs in from Keycloak's SSO session if there is one, else anonymous. Never navigates. */
  restore(): Promise<void>;
  /** Start-up housekeeping: PKCE state of abandoned sign-ins is removed from sessionStorage. */
  clearStaleState(): Promise<void>;
  subscribe(listener: () => void): () => void;
  /** Leaves for Keycloak; comes back to `returnTo` (path + query of this app). */
  signIn(returnTo: string): Promise<void>;
  /** Handles the redirect back from Keycloak; returns where to go next. */
  completeSignIn(url: string): Promise<string>;
  signOut(): Promise<void>;
  /** A valid access token (refreshed when about to expire), null when anonymous or expired. */
  getAccessToken(): Promise<string | null>;
  /** Refreshes now, even if the token still looks valid (a server refused it as expired); the new token or null. */
  refreshAccessToken(): Promise<string | null>;
  /** `fetch` with `Authorization` and `X-Request-Id`; survives an ended session by waiting for re-login (#64). */
  authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  /** Re-login in a popup (the expired-session dialog's button); true when the same user is signed in again. */
  reauthenticate(): Promise<boolean>;
  /** The user closed the expired-session dialog: waiting requests get their 401, the user stays expired (dismissed). */
  dismissReauthentication(): void;
  dispose(): void;
}

/** Refresh this long before `exp` (the realm's access token lives 5 min). */
const REFRESH_BEFORE_MS = 60_000;
/** A token with less than this left is refreshed before it is sent. */
const MIN_VALIDITY_MS = 30_000;
/** A refresh that failed for a transient reason (network, Keycloak 5xx, timeout) is retried after 2, 4, … 30 s. */
const RETRY_INITIAL_MS = 2_000;
const RETRY_MAX_MS = 30_000;

const newRequestId = () => crypto.randomUUID();

/** The answer for a request that was never sent because the session ended and the user did not sign in again. */
const unauthenticated = () =>
  new Response(
    JSON.stringify({ type: '/problems/unauthorized', title: 'Unauthorized', status: 401, code: 'UNAUTHENTICATED' }),
    { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
  );

export function createAuthClient(options: AuthClientOptions): AuthClient {
  let state: AuthState = { status: 'restoring' };
  /** Resolves when the start-up restore (or a callback) has decided the state. */
  let settle: () => void = () => undefined;
  const settled = new Promise<void>((resolve) => (settle = resolve));
  let tokens: TokenSet | undefined;
  let refreshing: Promise<TokenSet | undefined> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = RETRY_INITIAL_MS;
  /** Requests waiting for re-login: resolved with false when the user gave up, else with true. */
  let waiting: ((back: boolean) => void)[] = [];
  const listeners = new Set<() => void>();
  let portPromise: Promise<OidcPort> | undefined;

  /** Another person signed in: this page sends nothing more. */
  let replaced = false;

  const port = () => (portPromise ??= options.loadPort());

  function setState(next: AuthState) {
    state = next;
    if (next.status !== 'restoring') settle();
    for (const listener of listeners) listener();
  }

  function releaseWaiting(back: boolean) {
    const resolvers = waiting;
    waiting = [];
    for (const resolve of resolvers) resolve(back);
  }

  /** The user whose tokens the session holds (also while expired), undefined when anonymous. */
  const currentUserId = () => (state.status === 'signed-in' || state.status === 'expired' ? state.user.id : undefined);

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    if (tokens?.refreshToken === undefined) return;
    const delay = Math.max(0, tokens.expiresAt - REFRESH_BEFORE_MS - Date.now());
    refreshTimer = setTimeout(() => void refresh(), delay);
  }

  /** Whether `userId` is someone else than the user of this page; if so, the page is given up. */
  function takenOver(userId: string): boolean {
    const current = currentUserId();
    if (!replaced && current !== undefined && current !== userId) {
      replaced = true;
      clearTimeout(refreshTimer);
      tokens = undefined;
      options.endPage?.(true);
      releaseWaiting(true);
    }
    return replaced;
  }

  let announce: ((userId: string) => void) | undefined;

  /** Sets new tokens; undefined (and nothing set) when they carry no user, or not the user of this page. */
  function accept(next: TokenSet): AuthUser | undefined {
    const user = userOf(next.accessToken);
    if (user === undefined) return undefined;
    // A refresh is no news: only a sign-in is told to the other tabs, at once, also one this page will not take.
    if (state.status !== 'signed-in') announce?.(user.id);
    if (takenOver(user.id)) return undefined;
    tokens = next;
    setState({ status: 'signed-in', user });
    scheduleRefresh();
    return user;
  }

  function expire() {
    clearTimeout(refreshTimer);
    tokens = undefined;
    if (state.status === 'signed-in') setState({ status: 'expired', user: state.user });
  }

  /**
   * Refreshes with the refresh token. Only `invalid_grant` ends the session (expired → re-login dialog). A transient
   * failure keeps the tokens, which are still valid, and retries with backoff until `exp`; then the session has ended
   * too (DEVCR-V4 MINOR-2: a Keycloak restart must not ask every user to sign in again).
   */
  function refresh(): Promise<TokenSet | undefined> {
    const refreshToken = tokens?.refreshToken;
    if (refreshToken === undefined) {
      expire();
      return Promise.resolve(undefined);
    }
    refreshing ??= port()
      .then((p) => p.refresh(refreshToken))
      .then(
        (next) => {
          retryDelay = RETRY_INITIAL_MS;
          return accept(next) === undefined ? (expire(), undefined) : next;
        },
        (error: unknown) => {
          if (isGrantRefused(error)) {
            console.warn('[@mish/auth] token refresh refused; the session has ended', describeError(error));
            expire();
            return undefined;
          }
          const current = tokens;
          const left = current === undefined ? 0 : current.expiresAt - Date.now();
          if (current === undefined || left <= 0) {
            console.warn('[@mish/auth] token refresh failed until expiry; the session has ended', describeError(error));
            expire();
            return undefined;
          }
          console.warn('[@mish/auth] token refresh failed; retrying', describeError(error));
          clearTimeout(refreshTimer);
          refreshTimer = setTimeout(() => void refresh(), Math.min(retryDelay, left));
          retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
          return current;
        },
      )
      .finally(() => (refreshing = undefined));
    return refreshing;
  }

  async function getAccessToken(): Promise<string | null> {
    if (refreshing !== undefined) return (await refreshing)?.accessToken ?? null;
    if (tokens === undefined) return null;
    if (tokens.expiresAt - Date.now() > MIN_VALIDITY_MS) return tokens.accessToken;
    return (await refresh())?.accessToken ?? null;
  }

  /** A request while the user had dismissed the re-login asks again (the dialog reappears). */
  function askAgain() {
    if (state.status === 'expired' && state.dismissed === true) setState({ status: 'expired', user: state.user });
  }

  /**
   * Waits while the session is expired. true = go on (repeat the request); false = the user gave up (the request ends
   * with 401). On a page another user signed in on there is nothing to wait for: `send` refuses the request.
   */
  async function sessionBack(): Promise<boolean> {
    if (replaced) return true;
    return new Promise((resolve) => {
      waiting.push(resolve);
      askAgain();
    });
  }

  async function send(input: RequestInfo | URL, init: RequestInit | undefined, token: string | null) {
    if (replaced) throw new SessionUserChangedError();
    const headers = new Headers(init?.headers);
    if (token !== null) headers.set('Authorization', `Bearer ${token}`);
    if (!headers.has('X-Request-Id')) headers.set('X-Request-Id', newRequestId());
    return fetch(input, { ...init, headers });
  }

  async function authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    // Never send a request with a dead token or, after a failed re-login, without one: it waits or gets a 401.
    if (state.status === 'restoring') await settled;
    if (state.status === 'expired' && !(await sessionBack())) return unauthenticated();
    let token = await getAccessToken();
    if (token === null && state.status === 'expired') {
      if (!(await sessionBack())) return unauthenticated();
      token = await getAccessToken();
    }
    const response = await send(input, init, token);
    if (response.status !== 401 || token === null) return response;

    // The API refused a token we thought valid (clock skew, revoked): one refresh, else the session has ended.
    const fresh = state.status === 'signed-in' ? await refresh() : undefined;
    if (fresh !== undefined && fresh.accessToken !== token) {
      return send(input, init, fresh.accessToken);
    }
    if (state.status !== 'expired' || !(await sessionBack())) return response;
    return send(input, init, await getAccessToken());
  }

  async function reauthenticate(): Promise<boolean> {
    try {
      const p = await port();
      const callback = await options.popupSignin(await p.signinUrl({ returnTo: '/', mode: 'popup' }));
      const { tokens: next } = await p.completeSignin(callback);
      const user = accept(next);
      if (user === undefined) return false;
      releaseWaiting(true);
      return true;
    } catch (error) {
      console.warn('[@mish/auth] re-login did not complete', describeError(error));
      return false;
    }
  }

  return {
    getState: () => state,
    joinOtherTabs(join) {
      announce = join(takenOver);
    },
    async clearStaleState() {
      try {
        await (await port()).clearStaleState();
      } catch (error) {
        console.warn('[@mish/auth] stale sign-in state not cleared', describeError(error));
      }
    },
    async restore() {
      try {
        const p = await port();
        const callback = await options.silentSignin(await p.signinUrl({ returnTo: '/', mode: 'silent' }));
        const { tokens: next } = await p.completeSignin(callback);
        if (accept(next) !== undefined) return;
      } catch (error) {
        // No Keycloak session (login_required), Keycloak unreachable, frame blocked or timed out: simply anonymous.
        console.warn('[@mish/auth] no session restored', describeError(error));
      }
      if (state.status === 'restoring') setState({ status: 'anonymous' });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async signIn(returnTo) {
      const p = await port();
      options.navigate(await p.signinUrl({ returnTo: safeReturnTo(returnTo, options.origin), mode: 'redirect' }));
    },
    async completeSignIn(url) {
      try {
        const { tokens: next, returnTo } = await (await port()).completeSignin(url);
        return accept(next) === undefined ? '/' : safeReturnTo(returnTo, options.origin);
      } catch (error) {
        console.warn('[@mish/auth] sign-in callback failed', describeError(error));
        if (state.status === 'restoring') setState({ status: 'anonymous' });
        return '/';
      }
    },
    async signOut() {
      // The end-session URL first: if Keycloak cannot be reached the session stays as it was (DEVCR-V4 NIT 2) and the
      // caller tells the user; requests never go out half signed-out.
      const url = await (await port()).signoutUrl(tokens?.idToken);
      clearTimeout(refreshTimer);
      tokens = undefined;
      releaseWaiting(false);
      options.endPage?.(false);
      // S9 (R57, R65): drafts and queued answers of this user leave the browser with the session. Bounded inside
      // clearLocalData; a failure must not keep the user signed in.
      // A synchronous throw counts as a failure too (DEVCR-V11-3 MAJOR-1): never a half sign-out.
      await Promise.resolve()
        .then(() => options.clearLocalData?.())
        .catch(() => undefined);
      // The page leaves for Keycloak's end-session endpoint; the state stays until then, because an "anonymous" here
      // would make a route guard start a sign-in that races the logout (and Keycloak's session would still be alive).
      options.navigate(url);
    },
    getAccessToken,
    async refreshAccessToken() {
      if (tokens === undefined) return null;
      return (await refresh())?.accessToken ?? null;
    },
    authFetch,
    reauthenticate,
    dismissReauthentication() {
      tokens = undefined;
      clearTimeout(refreshTimer);
      // Not anonymous (DEVCR-V4 MINOR-3): a protected page would leave for Keycloak and the form would be lost.
      if (state.status === 'expired' || state.status === 'signed-in') {
        setState({ status: 'expired', user: state.user, dismissed: true });
      }
      releaseWaiting(false);
    },
    dispose() {
      clearTimeout(refreshTimer);
      settle();
      listeners.clear();
      releaseWaiting(false);
    },
  };
}
