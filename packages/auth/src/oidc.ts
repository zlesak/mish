// OidcPort over oidc-client-ts (ADR 0004 R16). Only `OidcClient` (the protocol: authorization request with PKCE S256,
// code exchange, refresh, end-session URL), not `UserManager`: its silent-renew iframe, popups and user store are 6.6
// kB more on every route (nfr.md shared-JS budget), and the session in ./session needs none of them.
import {
  OidcClient,
  WebStorageStateStore,
  type OidcMetadata,
  type RefreshState,
  type SigninResponse,
  type UserProfile,
} from 'oidc-client-ts';
import { SignInServiceError, SIGNED_OUT_STATE, type OidcPort, type SigninMode, type TokenSet } from './session';
import { browserStorage } from './storage';

/** How long a sign-in or a sign-out waits for Keycloak before it says that it cannot be reached. */
const REACH_MS = 5_000;

/**
 * The discovery document of Keycloak as it answers now; rejects when it cannot be reached or something else answers (a
 * maintenance page or a captive portal with 200). The sign-in and end-session URLs are built from metadata that may have
 * been read long before, so building them proves nothing: a window would open on a gateway's error page, and a page
 * that has dropped its session and drafts cannot take that back when the way to Keycloak then fails. One small request
 * past every cache, only on the way to Keycloak.
 */
async function reach(authority: string): Promise<Partial<OidcMetadata>> {
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(), REACH_MS);
  try {
    const response = await fetch(`${authority}/.well-known/openid-configuration`, {
      cache: 'no-store',
      credentials: 'omit',
      signal: giveUp.signal,
    });
    if (!response.ok) throw new Error(`Keycloak answered ${response.status}`);
    // Within the time limit too: the body may never end.
    const document = (await response.json()) as Partial<OidcMetadata> | null;
    const fields = ['issuer', 'authorization_endpoint', 'token_endpoint'] as const;
    if (!fields.every((field) => typeof document?.[field] === 'string')) throw new Error('not the discovery document');
    return document!;
  } finally {
    clearTimeout(timer);
  }
}

/** A code that is not exchanged in this time counts as the service not working. */
const EXCHANGE_MS = 10_000;
/** The same where a page is loading: there is no button to try again, and a slow line may need it. */
const PATIENT_EXCHANGE_MS = 30_000;

/** `work`, or a rejection after `ms`; what comes later is dropped. */
function within<T>(ms: number, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
    void work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export interface OidcSettings {
  /** Realm URL, e.g. https://mish.example/auth/realms/mish. */
  authority: string;
  /** Public client of the realm (`mish-spa`). */
  clientId: string;
  /** This app's origin. */
  origin: string;
  /** Full-page sign-in comes back here. */
  callbackPath: string;
  /** Hidden-frame restore and the re-login popup come back to this static page, which hands the URL to the app. */
  framePath: string;
  /** The language Keycloak's pages are asked for; without it Keycloak goes by the browser's. */
  language?: () => string;
}

export function createOidcPort(settings: OidcSettings): OidcPort {
  /** Read on first use: the page starts also where the browser forbids the storage (#841). */
  const options = () => {
    const store = browserStorage('sessionStorage');
    // Never another store instead: the library's default is localStorage.
    if (!store) throw new Error('no sessionStorage');
    return {
      authority: settings.authority,
      client_id: settings.clientId,
      redirect_uri: settings.origin + settings.callbackPath,
      post_logout_redirect_uri: `${settings.origin}/`,
      response_type: 'code',
      // The code and state come back in the URL fragment: never sent to nginx (access log) nor in a Referer (DEVCR-V4).
      response_mode: 'fragment' as const,
      scope: 'openid',
      // The PKCE verifier and `state` survive the redirect in this tab's sessionStorage and are deleted by the callback;
      // they are not tokens. The default store (localStorage) would share them with every tab.
      stateStore: new WebStorageStateStore({ store }),
      loadUserInfo: false,
    };
  };
  let oidc: OidcClient | undefined;
  /** Made on first use: with the document just read the library does not ask for it a second time. */
  const client = (metadata?: Partial<OidcMetadata>) =>
    (oidc ??= new OidcClient({ ...options(), ...(metadata === undefined ? {} : { metadata }) }));
  /** Claims of the last id token: oidc-client-ts checks that a refreshed id token belongs to the same `sub`. */
  let profile: UserProfile | undefined;

  const toTokens = (response: SigninResponse): TokenSet => {
    profile = response.profile;
    return {
      accessToken: response.access_token,
      ...(response.refresh_token === undefined ? {} : { refreshToken: response.refresh_token }),
      ...(response.id_token === undefined ? {} : { idToken: response.id_token }),
      // Keycloak always sends expires_in; without it assume the realm's 5 minutes rather than "already expired", which
      // would refresh in a loop.
      expiresAt: response.expires_at === undefined ? Date.now() + 300_000 : response.expires_at * 1000,
    };
  };

  const redirectUri = (mode: SigninMode) =>
    settings.origin + (mode === 'redirect' ? settings.callbackPath : settings.framePath);

  return {
    async signinUrl({ returnTo, mode }) {
      const metadata = await reach(settings.authority).catch((error: unknown) => {
        throw new SignInServiceError(error);
      });
      const request = await client(metadata).createSigninRequest({
        state: { returnTo },
        redirect_uri: redirectUri(mode),
        // Restore must never show Keycloak's login page in the hidden frame: no session = error login_required.
        ...(mode === 'silent' ? { prompt: 'none' } : {}),
        ...(mode !== 'silent' && settings.language ? { ui_locales: settings.language() } : {}),
      });
      return request.url;
    },
    async completeSignin(url, { patient } = {}) {
      // Local: a state this tab never issued throws here, not as a failure of the service.
      const { state: started } = await client().readSigninResponseState(url);
      const returnTo = (started.data as { returnTo?: unknown } | undefined)?.returnTo;
      // Only here: the library's own limit would also end every refresh on a slow line, until the session expired.
      const limit = patient ? PATIENT_EXCHANGE_MS : EXCHANGE_MS;
      const response = await within(limit, client().processSigninResponse(url)).catch((error: unknown) => {
        // An answer of OAuth (login_required, invalid_grant) came from a working service.
        if (error instanceof Error && error.name === 'ErrorResponse') throw error;
        throw new SignInServiceError(error, typeof returnTo === 'string' ? returnTo : undefined);
      });
      const state = response.userState as { returnTo?: unknown } | undefined;
      return { tokens: toTokens(response), returnTo: typeof state?.returnTo === 'string' ? state.returnTo : '/' };
    },
    async refresh(refreshToken) {
      // RefreshState is only a type in the package's runtime exports; the token client reads these fields.
      const state: RefreshState = {
        refresh_token: refreshToken,
        session_state: null,
        scope: 'openid',
        profile: profile ?? ({} as UserProfile),
      };
      return toTokens(await client().useRefreshToken({ state }));
    },
    async clearStaleState() {
      // It only reads the store, and runs before the first sign-in address: not through the one `client` keeps.
      await new OidcClient(options()).clearStaleState();
    },
    async signoutUrl(idToken) {
      const request = await client().createSignoutRequest({
        ...(idToken === undefined ? {} : { id_token_hint: idToken }),
        post_logout_redirect_uri: `${settings.origin}/`,
        extraQueryParams: { state: SIGNED_OUT_STATE },
      });
      await reach(settings.authority);
      return request.url;
    },
  };
}
