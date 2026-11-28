import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeJwt } from './test/fake-jwt';

const completeSignin = vi.fn();
const signinUrl = vi.fn(async () => 'https://kc/auth?state=s');
const clearStaleState = vi.fn(async () => undefined);
vi.mock('./oidc', () => ({
  createOidcPort: () => ({ signinUrl, completeSignin, refresh: vi.fn(), signoutUrl: vi.fn(), clearStaleState }),
}));
const frameSignin = vi.fn();
vi.mock('./browser', () => ({ frameSignin: (url: string) => frameSignin(url), popupSignin: vi.fn() }));

const tokens = (roles: string[]) => ({
  accessToken: fakeJwt({ sub: 'u-1', name: 'Alice', realm_access: { roles } }),
  refreshToken: 'r',
  expiresAt: Date.now() + 300_000,
});

async function freshModule() {
  vi.resetModules();
  const auth = await import('./index');
  auth.configureAuth({ authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' });
  return auth;
}

afterEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('startAuth', () => {
  it('callback URL: completes the sign-in and replaces the address with returnTo (no code/state left)', async () => {
    completeSignin.mockResolvedValueOnce({ tokens: tokens(['teacher']), returnTo: '/models/novy' });
    window.history.replaceState(null, '', '/prihlaseni#code=c&state=s&session_state=x');
    const auth = await freshModule();
    await auth.startAuth();
    expect(completeSignin).toHaveBeenCalledWith(`${window.location.origin}/prihlaseni#code=c&state=s&session_state=x`);
    expect(window.location.pathname + window.location.search).toBe('/models/novy');
    expect(auth.getAuthClient().getState().status).toBe('signed-in');
    expect(frameSignin).not.toHaveBeenCalled();
  });

  it('callback with a foreign returnTo goes home (open-redirect guard)', async () => {
    completeSignin.mockResolvedValueOnce({ tokens: tokens([]), returnTo: 'https://evil.example/' });
    window.history.replaceState(null, '', '/prihlaseni#code=c&state=s');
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
    window.history.replaceState(null, '', '/prihlaseni#code=c&state=stale');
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
    expect(isSigninCallback(new URL(`${o}/prihlaseni#code=c&state=s`))).toBe(true);
    expect(isSigninCallback(new URL(`${o}/prihlaseni#error=access_denied&state=s`))).toBe(true);
    expect(isSigninCallback(new URL(`${o}/prihlaseni`))).toBe(false);
    expect(isSigninCallback(new URL(`${o}/prihlaseni#code=c`))).toBe(false);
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
    await act(() => auth.getAuthClient().completeSignIn('https://app/prihlaseni#code=c&state=s'));
    expect(screen.getByText('signed-in:Alice:true:false')).toBeTruthy();
  });
});
