// #841: a browser that forbids site data throws from the getter on `window` itself.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserStorage, canSignIn } from '../src/storage';
import { createOidcPort } from '../src/oidc';
import { createAuthClient, type AuthClientOptions, type OidcPort } from '../src/session';

const forbid = () => {
  for (const kind of ['localStorage', 'sessionStorage'] as const) {
    vi.spyOn(window, kind, 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
  }
};

afterEach(() => vi.restoreAllMocks());

const client = () => {
  const port = { signinUrl: vi.fn(async () => 'https://sso.test/auth') };
  const options = {
    loadPort: vi.fn(async () => port as unknown as OidcPort),
    navigate: vi.fn(),
    replace: vi.fn(),
    popupSignin: vi.fn(),
    silentSignin: vi.fn(),
    origin: window.location.origin,
  } satisfies AuthClientOptions;
  return { auth: createAuthClient(options), options, port };
};

describe('#841: site data forbidden', () => {
  it('gives no store and allows no sign-in', () => {
    expect(browserStorage('localStorage')).toBe(window.localStorage);
    expect(canSignIn()).toBe(true);
    forbid();
    expect(browserStorage('localStorage')).toBeUndefined();
    expect(browserStorage('sessionStorage')).toBeUndefined();
    expect(canSignIn()).toBe(false);
  });

  it('allows no sign-in with cookies off, or a store that takes nothing', () => {
    vi.spyOn(navigator, 'cookieEnabled', 'get').mockReturnValue(false);
    expect(canSignIn()).toBe(false);
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(canSignIn()).toBe(false);
  });

  it('is anonymous and blocked at start-up and asks Keycloak for nothing', async () => {
    forbid();
    const { auth, options } = client();
    expect(auth.finishSignOut(`${window.location.origin}/`)).toBe(false);
    await auth.restore();
    expect(auth.getState()).toEqual({ status: 'anonymous', blocked: true });
    expect(options.loadPort).not.toHaveBeenCalled();
    expect(options.silentSignin).not.toHaveBeenCalled();
  });

  it('does not leave for Keycloak; a button goes to /sign-in, which says why', async () => {
    forbid();
    const { auth, options, port } = client();
    await expect(auth.signIn('/models')).rejects.toThrow();
    await auth.signInFromPage('/models');
    expect(port.signinUrl).not.toHaveBeenCalled();
    expect(options.navigate).toHaveBeenCalledExactlyOnceWith('/sign-in?return=%2Fmodels');
    expect(auth.getState()).toEqual({ status: 'anonymous', blocked: true });
  });

  it('builds the OIDC port without touching a store, and never falls back to localStorage', async () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const local = vi.spyOn(window, 'localStorage', 'get');
    const port = createOidcPort({
      authority: 'https://sso.test/realms/mish',
      clientId: 'mish-spa',
      origin: window.location.origin,
      callbackPath: '/sign-in',
      framePath: '/auth-callback.html',
    });
    await expect(port.clearStaleState()).rejects.toThrow('no sessionStorage');
    expect(local).not.toHaveBeenCalled();
  });
});
