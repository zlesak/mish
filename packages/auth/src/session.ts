// The sign-in session of the page (ADR 0004 R16): tokens live only in this closure, never in Web Storage, a cookie or
// the URL. The OIDC protocol (PKCE, token endpoint) sits behind `OidcPort` (oidc-client-ts in ./oidc). After a page
// load the session is restored from Keycloak's SSO session without leaving the page (prompt=none in a hidden frame).
import { describeError, isGrantRefused } from './log';
import { safeReturnTo } from './return-to';
import { browserStorage, canSignIn } from './storage';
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
  /** `patient`: a page is loading and waits longer than a person at the sign-in window. */
  completeSignin(url: string, options?: { patient?: boolean }): Promise<{ tokens: TokenSet; returnTo: string }>;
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

/** `state` of the end-session request: Keycloak adds it to the way back once it has ended the session. */
export const SIGNED_OUT_STATE = 'signed-out';
/** When and who is signing out of this tab (`<ms> <userId>`), until Keycloak brings it back. */
export const SIGNED_OUT_KEY = 'mish.signed-out';
/**
 * How long after the click a sign-out still deletes what the browser keeps when it arrives (the way back from Keycloak,
 * a tab that hears of it). A return takes seconds, on a slow network perhaps a minute; a tab frozen or a confirmation
 * left open for longer may find somebody else's drafts there, as every tab shares them.
 */
const SIGN_OUT_FRESH_MS = 60_000;
/** A missing or broken time, or one ahead of the clock, is not recent: in doubt nothing is deleted. */
const isRecent = (at: number) => Date.now() - at >= 0 && Date.now() - at <= SIGN_OUT_FRESH_MS;

/** redirect = the whole page goes to Keycloak; popup = re-login window; silent = prompt=none in a hidden frame. */
export type SigninMode = 'redirect' | 'popup' | 'silent';

export type AuthState =
  /** Start-up: asking Keycloak whether the browser still has a session. */
  | { readonly status: 'restoring' }
  /** `unavailable`: the start-up restore got no answer from the sign-in service, so who is here is not known. */
  /** `signingIn`: a press is on its way to Keycloak. `blocked`: the browser lets the site keep no data (#841). */
  | { readonly status: 'anonymous'; readonly unavailable?: true; readonly blocked?: true; readonly signingIn?: true }
  | { readonly status: 'signed-in'; readonly user: AuthUser }
  /**
   * Keycloak ended the session (refresh refused): requests wait until the user signs in again in place. `dismissed`:
   * the user closed the re-login dialog; the page stays (no redirect, the form keeps its content) and offers the
   * re-login inline; the next request opens the dialog again.
   */
  | { readonly status: 'expired'; readonly user: AuthUser; readonly dismissed?: boolean };

/** The sign-in service does not answer: no address of it is handed out. */
export class SignInServiceError extends Error {
  /** `returnTo`: where the sign-in that could not be finished was going. */
  constructor(
    cause?: unknown,
    readonly returnTo?: string,
  ) {
    super('the sign-in service does not answer', { cause });
    this.name = 'SignInServiceError';
  }
}

/** What one tab tells the others: who signed in, or (with `signedOutAt`, when they clicked; NaN unknown) out. */
export type TabListener = (userId: string, signedOutAt?: number) => void;

export interface AuthClientOptions {
  loadPort: () => Promise<OidcPort>;
  /** Full-page navigation (sign-in, sign-out). */
  navigate: (url: string) => void;
  /** The same, leaving no way back to the current address. */
  replace: (url: string) => void;
  /** Re-login without leaving the page: opens the authorization URL in a popup, resolves with its callback URL. */
  popupSignin: (url: string | Promise<string>) => Promise<string>;
  /** Session restore: loads the prompt=none authorization URL in a hidden frame, resolves with its callback URL. */
  silentSignin: (url: string) => Promise<string>;
  /** This app's origin (returnTo must stay on it). */
  origin: string;
  /** Deletes the user's data kept in the browser (local-data.ts); awaited by signOut, must not reject or hang. */
  clearLocalData?: () => Promise<void>;
  /**
   * The page is over for its user: they sign out here, or another person signed in (`otherUser`) and the page must be
   * replaced (its subscribers never see the new user), or they signed out in another tab (`forget` deletes what the
   * browser kept for them; the page is replaced too). `signOutUrl`: they sign out here and the page is about to leave
   * for it.
   */
  endPage?: (otherUser: boolean, forget?: () => Promise<void>, signOutUrl?: string) => void;
}

export interface AuthClient {
  getState(): AuthState;
  /** `join` tells the other tabs who signs in or out here (its result) and calls `heard` with who does there. */
  joinOtherTabs(join: (heard: TabListener) => TabListener): void;
  /**
   * Start-up: whether `url` is Keycloak's way back from this tab's sign-out. The session has ended then: the other
   * tabs are told, and what was stored meanwhile is deleted unless the click is long past.
   */
  finishSignOut(url: string): boolean;
  /** Start-up: signs in from Keycloak's SSO session if there is one, else anonymous. Never navigates. */
  restore(): Promise<void>;
  /** Start-up housekeeping: PKCE state of abandoned sign-ins is removed from sessionStorage. */
  clearStaleState(): Promise<void>;
  subscribe(listener: () => void): () => void;
  /**
   * Leaves for Keycloak; comes back to `returnTo` (path + query of this app). `replace`: the current address is a page
   * that only starts the sign-in, so Back must not come to it.
   */
  signIn(returnTo: string, options?: { replace?: boolean }): Promise<void>;
  /** `signIn` for a button: a failure goes to `/sign-in`, which says so. */
  signInFromPage(returnTo: string): Promise<void>;
  /** Handles the redirect back from Keycloak; returns where to go next. */
  completeSignIn(url: string): Promise<string>;
  /**
   * Ends the session here and in Keycloak. `stillWanted` is asked once, when Keycloak has answered and before anything
   * is dropped: the page stayed usable meanwhile. False = it said no and nothing has changed. After true another call
   * does nothing more; after false or a rejection it can be tried again.
   */
  signOut(stillWanted?: () => Promise<boolean>): Promise<boolean>;
  /** A valid access token (refreshed when about to expire), null when anonymous or expired. */
  getAccessToken(): Promise<string | null>;
  /** Refreshes now, even if the token still looks valid (a server refused it as expired); the new token or null. */
  refreshAccessToken(): Promise<string | null>;
  /** `fetch` with `Authorization` and `X-Request-Id`; survives an ended session by waiting for re-login (#64). */
  authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  /** Re-login in a popup (the expired-session dialog's button); true when the same user is signed in again. */
  reauthenticate(onUnavailable?: () => void): Promise<boolean>;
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

/** A sign-out question answered later than this: Keycloak is asked once more before anything is dropped. */
const SIGN_OUT_RECHECK_AFTER_MS = 10_000;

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

  /** Another person signed in, or the user signed out in another tab: this page sends nothing more. */
  let replaced = false;
  /** Signed out in another tab while this one was still restoring that session. */
  let gone: string | undefined;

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

  /** S9 (R57, R65): drafts and queued answers of this user leave the browser with the session. */
  const forget = () =>
    // Bounded inside clearLocalData. A synchronous throw counts as a failure too (DEVCR-V11-3 MAJOR-1): a failure must
    // not keep the user signed in.
    Promise.resolve()
      .then(() => options.clearLocalData?.())
      // eslint-disable-next-line mish/no-dropped-rejection -- a failed clean-up must not keep the user signed in, see above
      .catch(() => undefined);

  /** The page is given up: nothing more is sent from it. */
  function giveUp(...end: Parameters<NonNullable<AuthClientOptions['endPage']>>) {
    replaced = true;
    clearTimeout(refreshTimer);
    tokens = undefined;
    options.endPage?.(...end);
    releaseWaiting(true);
  }

  /** Whether `userId` is someone else than the user of this page; if so, the page is given up. */
  function takenOver(userId: string): boolean {
    const current = currentUserId();
    if (!replaced && current !== undefined && current !== userId) giveUp(true);
    return replaced;
  }

  function heard(userId: string, signedOutAt?: number) {
    if (signedOutAt === undefined) takenOver(userId);
    else if (state.status === 'restoring') gone = userId;
    else if (!replaced && currentUserId() === userId) {
      // Heard of late, the page still ends, but what is stored may be newer than the sign-out.
      giveUp(false, isRecent(signedOutAt) ? forget : () => Promise.resolve());
    }
  }

  let announce: TabListener | undefined;

  /** The sign-out on its way or done: a second press joins it instead of starting another. */
  let signingOut: Promise<boolean> | undefined;

  async function leave(stillWanted?: () => Promise<boolean>): Promise<boolean> {
    // The end-session URL first: if Keycloak cannot be reached the session stays as it was (DEVCR-V4 NIT 2), with what
    // the browser keeps, and the caller tells the user; requests never go out half signed-out.
    const ask = async () => (await port()).signoutUrl(tokens?.idToken);
    let url = await ask();
    // Another person signed in, or this one signed out in another tab, while Keycloak was asked: the page is over.
    if (replaced) return false;
    if (stillWanted) {
      const asked = Date.now();
      if (!(await stillWanted())) return false;
      // A question stood open long enough for Keycloak to have gone meanwhile.
      if (!replaced && Date.now() - asked > SIGN_OUT_RECHECK_AFTER_MS) url = await ask();
    }
    if (replaced) return false;
    const userId = currentUserId();
    clearTimeout(refreshTimer);
    tokens = undefined;
    releaseWaiting(false);
    options.endPage?.(false, undefined, url);
    await forget();
    // The other tabs hear of it only when Keycloak has ended the session (finishSignOut): until then it may stay.
    if (userId !== undefined) browserStorage('sessionStorage')?.setItem(SIGNED_OUT_KEY, `${Date.now()} ${userId}`);
    // The page leaves for Keycloak's end-session endpoint; the state stays until then, because an "anonymous" here
    // would make a route guard start a sign-in that races the logout (and Keycloak's session would still be alive).
    options.navigate(url);
    return true;
  }

  /** Sets new tokens; undefined (and nothing set) when they carry no user, or not the user of this page. */
  function accept(next: TokenSet): AuthUser | undefined {
    const user = userOf(next.accessToken);
    if (user === undefined || (state.status === 'restoring' && user.id === gone)) return undefined;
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
    // Marked here, where `fetch` throws: only this TypeError is a lost connection, not one of a bug (#716).
    return fetch(input, { ...init, headers }).catch((error: unknown) => {
      if (error instanceof TypeError) Object.assign(error, { network: true });
      throw error;
    });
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

  /** Signed out as far as this page knows; `unavailable` when the sign-in service is why. */
  function setAnonymous(error: unknown) {
    setState(
      error instanceof SignInServiceError ? { status: 'anonymous', unavailable: true } : { status: 'anonymous' },
    );
  }

  /** True where no sign-in can work: the state then says so, and nothing is asked of Keycloak. */
  function blocked(): boolean {
    if (canSignIn()) return false;
    if (state.status === 'restoring' || state.status === 'anonymous') setState({ status: 'anonymous', blocked: true });
    return true;
  }

  async function signIn(returnTo: string, { replace = false } = {}): Promise<void> {
    if (blocked()) throw new Error('the browser lets this site keep no data');
    const p = await port();
    const url = await p.signinUrl({ returnTo: safeReturnTo(returnTo, options.origin), mode: 'redirect' });
    (replace ? options.replace : options.navigate)(url);
  }

  async function reauthenticate(onUnavailable?: () => void): Promise<boolean> {
    try {
      // The window opens now, with the click still counting; the address follows.
      const address = port().then((p) => p.signinUrl({ returnTo: '/', mode: 'popup' }));
      // With a blocked window nobody waits for the address.
      // eslint-disable-next-line mish/no-dropped-rejection -- awaited by popupSignin; this only covers a blocked window
      address.catch(() => undefined);
      const callback = await options.popupSignin(address);
      const p = await port();
      const { tokens: next } = await p.completeSignin(callback);
      const user = accept(next);
      if (user === undefined) return false;
      releaseWaiting(true);
      return true;
    } catch (error) {
      console.warn('[@mish/auth] re-login did not complete', describeError(error));
      // No address, or the code of the window could not be exchanged.
      if (error instanceof SignInServiceError) onUnavailable?.();
      return false;
    }
  }

  return {
    getState: () => state,
    joinOtherTabs(join) {
      announce = join(heard);
    },
    finishSignOut(url) {
      const store = browserStorage('sessionStorage');
      const note = store?.getItem(SIGNED_OUT_KEY) ?? null;
      store?.removeItem(SIGNED_OUT_KEY);
      if (note === null || new URL(url).searchParams.get('state') !== SIGNED_OUT_STATE) return false;
      const space = note.indexOf(' ');
      const at = space > 0 ? Number(note.slice(0, space)) : Number.NaN;
      announce?.(note.slice(space + 1), at);
      if (isRecent(at)) void forget();
      return true;
    },
    async clearStaleState() {
      try {
        await (await port()).clearStaleState();
      } catch (error) {
        console.warn('[@mish/auth] stale sign-in state not cleared', describeError(error));
      }
    },
    async restore() {
      if (blocked()) return;
      try {
        const p = await port();
        const callback = await options.silentSignin(await p.signinUrl({ returnTo: '/', mode: 'silent' }));
        const { tokens: next } = await p.completeSignin(callback, { patient: true });
        if (accept(next) !== undefined) return;
      } catch (error) {
        // No Keycloak session (login_required), Keycloak unreachable, frame blocked or timed out: simply anonymous.
        console.warn('[@mish/auth] no session restored', describeError(error));
        // Also after an earlier try that could not ask: what holds now is said.
        if (state.status === 'restoring' || (state.status === 'anonymous' && state.unavailable)) setAnonymous(error);
        return;
      }
      if (state.status === 'restoring') setState({ status: 'anonymous' });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    signIn,
    async signInFromPage(returnTo) {
      // The service is asked before the page leaves, which can take seconds.
      if (state.status === 'anonymous') {
        setState({ ...state, signingIn: true });
        // A page brought back by Back (bfcache) is not on its way any more.
        globalThis.addEventListener?.(
          'pageshow',
          () => {
            if (state.status !== 'anonymous') return;
            setState(state.unavailable ? { status: 'anonymous', unavailable: true } : { status: 'anonymous' });
          },
          { once: true },
        );
      }
      try {
        await signIn(returnTo);
      } catch (error) {
        console.warn('[@mish/auth] sign-in did not start', describeError(error));
        options.navigate(`/sign-in?return=${encodeURIComponent(safeReturnTo(returnTo, options.origin))}`);
      }
    },
    async completeSignIn(url) {
      try {
        const { tokens: next, returnTo } = await (await port()).completeSignin(url, { patient: true });
        return accept(next) === undefined ? '/' : safeReturnTo(returnTo, options.origin);
      } catch (error) {
        console.warn('[@mish/auth] sign-in callback failed', describeError(error));
        if (state.status === 'restoring') setAnonymous(error);
        // Back to the page of the press, which says that signing in does not work.
        const returnTo = error instanceof SignInServiceError ? error.returnTo : undefined;
        return safeReturnTo(returnTo ?? '/', options.origin);
      }
    },
    signOut(stillWanted) {
      // Kept once it is done: the page is on its way, and a second round could only fail and claim nothing was deleted.
      signingOut ??= leave(stillWanted).then(
        (done) => {
          if (!done) signingOut = undefined;
          return done;
        },
        (error: unknown) => {
          signingOut = undefined;
          throw error;
        },
      );
      return signingOut;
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
