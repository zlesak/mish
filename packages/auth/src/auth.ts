// The page's one auth client. The shell configures it at start-up (configureAuth + startAuth); remotes use it through
// useAuth, authFetch and getAccessToken. @mish/auth is a host-provided singleton, so this module exists once.
import { frameSignin, popupSignin } from './browser';
import { clearLocalData } from './local-data';
import { createOidcPort } from './oidc';
import { safeReturnTo } from './return-to';
import { createAuthClient, SIGNED_OUT_STATE, type AuthClient, type OidcPort } from './session';
import { pageEnd, userChannel } from './start-over';

/** Full-page sign-in comes back here (the shell's sign-in route). */
export const CALLBACK_PATH = '/sign-in';
/** Hidden-frame restore and the re-login popup come back to this static page of the shell (apps/shell/public). */
export const FRAME_PATH = '/auth-callback.html';
/** Where another person starts when they take over a page (the shell's overview). */
const START_PATH = '/dashboard';

export interface AuthSettings {
  /** Realm URL, e.g. `${location.origin}/auth/realms/mish`. */
  authority: string;
  clientId: string;
  /**
   * Text of the button that loads the app when the page is over (another person took it, or `signedOut` in another
   * tab) and the new one does not load by itself.
   */
  reloadText?: (signedOut: boolean) => string;
  /** Text of the button that finishes a sign-out whose way to Keycloak did not work. */
  signOutText?: () => string;
  /** The language the sign-in page is asked for (`ui_locales`), read at each sign-in. */
  language?: () => string;
}

/** Replaceable browser and protocol parts (component tests of the shell drive the whole flow without Keycloak). */
export interface AuthEnvironment {
  port: OidcPort;
  navigate: (url: string) => void;
  /** Full-page navigation that leaves no way back to the current address. */
  replace: (url: string) => void;
  popupSignin: (url: string | Promise<string>) => Promise<string>;
  silentSignin: (url: string) => Promise<string>;
  clearLocalData: () => Promise<void>;
}

let client: AuthClient | undefined;

/** Creates the page's auth client once (the shell, at start-up); later calls return the same client. */
export function configureAuth(settings: AuthSettings, environment: Partial<AuthEnvironment> = {}): AuthClient {
  if (client !== undefined) return client;
  const origin = window.location.origin;
  const port =
    environment.port ?? createOidcPort({ ...settings, origin, callbackPath: CALLBACK_PATH, framePath: FRAME_PATH });
  const navigate = environment.navigate ?? ((url: string) => window.location.assign(url));
  const replace = environment.replace ?? ((url: string) => window.location.replace(url));
  client = createAuthClient({
    loadPort: async () => port,
    navigate,
    replace,
    endPage: pageEnd(replace, START_PATH, settings.reloadText ?? (() => 'MISH'), settings.signOutText),
    popupSignin: environment.popupSignin ?? popupSignin,
    silentSignin: environment.silentSignin ?? ((url) => frameSignin(url)),
    clearLocalData: environment.clearLocalData ?? (() => clearLocalData()),
    origin,
  });
  return client;
}

export function getAuthClient(): AuthClient {
  if (client === undefined) throw new Error('@mish/auth: configureAuth() has not been called (the shell does it)');
  return client;
}

/** Parameters of Keycloak's redirect back: in the fragment (`response_mode=fragment`). */
export function callbackParams(url: URL): URLSearchParams {
  return new URLSearchParams(url.hash.startsWith('#') ? url.hash.slice(1) : url.hash);
}

/** The URL is Keycloak's redirect back to the sign-in route (a code or an error, with our `state`, in the fragment). */
export function isSigninCallback(url: URL): boolean {
  const params = callbackParams(url);
  return url.pathname === CALLBACK_PATH && params.has('state') && (params.has('code') || params.has('error'));
}

/**
 * A page that could not ask who is here asks once more when the user comes back to it or the connection does; no
 * polling.
 */
function askAgainWhenBack(auth: AuthClient) {
  let asking = false;
  const ask = () => {
    const state = auth.getState();
    if (asking || state.status !== 'anonymous' || !state.unavailable) return;
    asking = true;
    void auth.restore().finally(() => (asking = false));
  };
  window.addEventListener('focus', ask);
  window.addEventListener('online', ask);
}

/**
 * Start-up: finishes a full-page sign-in (and drops code and state from the address bar), otherwise restores the
 * session from Keycloak's SSO session in a hidden frame. A failed callback (stale or replayed state) still tries the
 * restore: Keycloak may have a session — unless the service did not answer: then the page shows that at once.
 * Never navigates away; anonymous when there is no session.
 */
export async function startAuth(): Promise<void> {
  const auth = getAuthClient();
  askAgainWhenBack(auth);
  auth.joinOtherTabs(userChannel);
  void auth.clearStaleState();
  const url = new URL(window.location.href);
  auth.finishSignOut(url.href);
  // The mark of the way back from a sign-out goes from the address, whether or not this tab has anything to tell.
  if (url.searchParams.get('state') === SIGNED_OUT_STATE) {
    const clean = new URL(url);
    clean.searchParams.delete('state');
    // The whole address: a path that starts with two slashes alone would be another host.
    window.history.replaceState(null, '', clean.href);
  }
  if (!isSigninCallback(url)) return auth.restore();
  const returnTo = await auth.completeSignIn(url.href);
  window.history.replaceState(null, '', safeReturnTo(returnTo, window.location.origin));
  const state = auth.getState();
  if (state.status === 'anonymous' && !state.unavailable) await auth.restore();
}

export const getAccessToken = (): Promise<string | null> => getAuthClient().getAccessToken();
export const refreshAccessToken = (): Promise<string | null> => getAuthClient().refreshAccessToken();
export const authFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
  getAuthClient().authFetch(input, init);
