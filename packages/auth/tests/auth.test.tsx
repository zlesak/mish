import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeJwt } from './fake-jwt';

const completeSignin = vi.fn();
const signinUrl = vi.fn(async () => 'https://kc/auth?state=s');
const clearStaleState = vi.fn(async () => undefined);
vi.mock('../src/oidc', () => ({
  createOidcPort: () => ({ signinUrl, completeSignin, refresh: vi.fn(), signoutUrl: vi.fn(), clearStaleState }),
}));
const frameSignin = vi.fn();
vi.mock('../src/browser', () => ({ frameSignin: (url: string) => frameSignin(url), popupSignin: vi.fn() }));

const tokens = (roles: string[]) => ({
  accessToken: fakeJwt({ sub: 'u-1', name: 'Alice', realm_access: { roles } }),
  refreshToken: 'r',
  expiresAt: Date.now() + 300_000,
});

async function freshModule() {
  vi.resetModules();
  const auth = await import('../src/index');
  auth.configureAuth({ authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' });
  return auth;
}

afterEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('startAuth', () => {
  it('callback URL: completes the sign-in and replaces the address with returnTo (no code/state left)', async () => {
    completeSignin.mockResolvedValueOnce({ tokens: tokens(['teacher']), returnTo: '/models/new' });
    window.history.replaceState(null, '', '/sign-in#code=c&state=s&session_state=x');
    const auth = await freshModule();
    await auth.startAuth();
    expect(completeSignin).toHaveBeenCalledWith(`${window.location.origin}/sign-in#code=c&state=s&session_state=x`, {
      patient: true,
    });
    expect(window.location.pathname + window.location.search).toBe('/models/new');
    expect(auth.getAuthClient().getState().status).toBe('signed-in');
    expect(frameSignin).not.toHaveBeenCalled();
  });

  it('callback with a foreign returnTo goes home (open-redirect guard)', async () => {
    completeSignin.mockResolvedValueOnce({ tokens: tokens([]), returnTo: 'https://evil.example/' });
    window.history.replaceState(null, '', '/sign-in#code=c&state=s');
    const auth = await freshModule();
    await auth.startAuth();
    expect(window.location.pathname).toBe('/');
  });

  it('any other page: silent restore in a hidden frame; no session → anonymous', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    frameSignin.mockRejectedValueOnce(new Error('silent sign-in timed out'));
    window.history.replaceState(null, '', '/models');
    const auth = await freshModule();
    await auth.startAuth();
    expect(frameSignin).toHaveBeenCalledWith('https://kc/auth?state=s');
    expect(signinUrl).toHaveBeenCalledWith({ returnTo: '/', mode: 'silent' });
    expect(auth.getAuthClient().getState()).toEqual({ status: 'anonymous' });
  });

  it('a failed full-page callback falls back to the silent restore (Keycloak may still have a session)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    completeSignin.mockRejectedValueOnce(new Error('state not found'));
    completeSignin.mockResolvedValueOnce({ tokens: tokens(['student']), returnTo: '/' });
    frameSignin.mockResolvedValueOnce('https://app/auth-callback.html#code=c2&state=s2');
    window.history.replaceState(null, '', '/sign-in#code=c&state=stale');
    const auth = await freshModule();
    await auth.startAuth();
    expect(frameSignin).toHaveBeenCalledTimes(1);
    expect(auth.getAuthClient().getState().status).toBe('signed-in');
    expect(window.location.pathname + window.location.hash).toBe('/');
  });

  it('start-up removes stale PKCE state of abandoned sign-ins', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    frameSignin.mockRejectedValueOnce(new Error('timed out'));
    const auth = await freshModule();
    await auth.startAuth();
    expect(clearStaleState).toHaveBeenCalled();
  });

  it('isSigninCallback needs the sign-in path, state and a code or an error', async () => {
    const { isSigninCallback } = await freshModule();
    const o = 'https://app';
    expect(isSigninCallback(new URL(`${o}/sign-in#code=c&state=s`))).toBe(true);
    expect(isSigninCallback(new URL(`${o}/sign-in#error=access_denied&state=s`))).toBe(true);
    expect(isSigninCallback(new URL(`${o}/sign-in`))).toBe(false);
    expect(isSigninCallback(new URL(`${o}/sign-in#code=c`))).toBe(false);
    expect(isSigninCallback(new URL(`${o}/models?code=c&state=s`))).toBe(false);
  });
});

describe('useAuth', () => {
  it('re-renders on sign-in and answers hasRole from the token roles', async () => {
    completeSignin.mockResolvedValueOnce({ tokens: tokens(['student']), returnTo: '/' });
    const auth = await freshModule();
    function Probe() {
      const { state, user, hasRole } = auth.useAuth();
      return (
        <p>
          {state.status}:{user?.name ?? '-'}:{String(hasRole('student'))}:{String(hasRole('teacher'))}
        </p>
      );
    }
    render(<Probe />);
    expect(screen.getByText('restoring:-:false:false')).toBeTruthy();
    await act(() => auth.getAuthClient().completeSignIn('https://app/sign-in#code=c&state=s'));
    expect(screen.getByText('signed-in:Alice:true:false')).toBeTruthy();
  });
});

describe('another person takes the page over', () => {
  it('the overview replaces the address, so that the previous one is not a step back', async () => {
    const auth = await freshModule();
    const other = { ...tokens([]), accessToken: fakeJwt({ sub: 'u-2', realm_access: { roles: [] } }) };
    completeSignin.mockResolvedValueOnce({ tokens: tokens([]), returnTo: '/' });
    completeSignin.mockResolvedValueOnce({ tokens: other, returnTo: '/' });
    await auth.getAuthClient().completeSignIn('https://app/sign-in#code=c&state=s');
    const replace = vi.fn();
    const { origin } = window.location;
    vi.stubGlobal('location', { origin, replace, assign: vi.fn() });
    await auth.getAuthClient().completeSignIn('https://app/sign-in#code=c2&state=s2');
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/dashboard'));
    vi.unstubAllGlobals();
    document.body.removeAttribute('style');
    document.documentElement.querySelector(':scope > button')?.remove();
  });
});

describe('the sign-in service returns', () => {
  it.each(['focus', 'online'])('a page that could not ask asks again on %s, and only such a page', async (event) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const auth = await freshModule();
    const { SignInServiceError } = auth;
    signinUrl.mockRejectedValueOnce(new SignInServiceError());
    await auth.startAuth();
    expect(auth.getAuthClient().getState()).toEqual({ status: 'anonymous', unavailable: true });
    frameSignin.mockRejectedValue(new Error('login_required'));
    window.dispatchEvent(new Event(event));
    window.dispatchEvent(new Event(event));
    await vi.waitFor(() => expect(auth.getAuthClient().getState()).toEqual({ status: 'anonymous' }));
    window.dispatchEvent(new Event(event));
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The start-up and one more.
    expect(signinUrl).toHaveBeenCalledTimes(2);
    frameSignin.mockReset();
  });

  // Last: their pages stay unable to ask, and would answer a later test's focus event.
  it('a callback the service does not finish ends on the page of the press, without another attempt first', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    window.history.replaceState(null, '', '/sign-in#code=c&state=s');
    const auth = await freshModule();
    completeSignin.mockRejectedValueOnce(new auth.SignInServiceError(undefined, '/models/new'));
    await auth.startAuth();
    expect(window.location.pathname + window.location.hash).toBe('/models/new');
    expect(auth.getAuthClient().getState()).toEqual({ status: 'anonymous', unavailable: true });
    expect(frameSignin).not.toHaveBeenCalled();
  });

  it('that address too is only a path of this origin', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    window.history.replaceState(null, '', '/sign-in#code=c&state=s');
    const auth = await freshModule();
    completeSignin.mockRejectedValueOnce(new auth.SignInServiceError(undefined, '//evil.example/x'));
    await auth.startAuth();
    expect(window.location.pathname).toBe('/');
  });
});
