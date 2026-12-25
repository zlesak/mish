// @vitest-environment jsdom
// DEVCR-V4 MAJOR-1 probe: a signed-in user on /sign-in?return=/a/..//evil.example/x must stay in the app (it got the
// shell's error page, because the router refused the protocol-relative target).
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Each test imports a fresh @mish/auth (vi.resetModules); on a loaded machine (turbo runs every package at once, a busy
// Docker VM) the first import can take seconds, which is not a failure of the code under test (DEVCR-V4 MINOR-5).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Where() {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname + search}</p>;
}

async function renderSignIn(returnTo: string) {
  const setup = await freshAuth(tokensFor('alice', ['teacher']));
  const { SignInPage } = await import('../../src/auth/SignInPage');
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[`/sign-in?return=${encodeURIComponent(returnTo)}`]}>
        <Routes>
          <Route path="/sign-in" element={<SignInPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </I18nextProvider>,
  );
  await act(() => setup.client.restore());
  return setup;
}

describe('SignInPage (/sign-in?return=)', () => {
  it('a signed-in user goes to the return path of this origin', async () => {
    await renderSignIn('/models/new?x=1');
    expect((await screen.findByTestId('where')).textContent).toBe('/models/new?x=1');
  });

  // R54: "home" of a signed-in user is the overview; a foreign target never reaches the router (and no error page).
  it.each(['/a/..//evil.example/x', '//evil.example/x', 'https://evil.example/x', '/%2F%2Fevil.example'])(
    'a foreign or protocol-relative return path (%s) goes to the overview, no error page',
    async (returnTo) => {
      const { environment } = await renderSignIn(returnTo);
      expect((await screen.findByTestId('where')).textContent).toBe('/dashboard');
      expect(environment.navigate).not.toHaveBeenCalled();
    },
  );

  it('R54: signing in from the landing page (`/`) or without a target lands on the overview, any other page stays', async () => {
    await renderSignIn('/');
    expect((await screen.findByTestId('where')).textContent).toBe('/dashboard');
    cleanup();
    await renderSignIn('');
    expect((await screen.findByTestId('where')).textContent).toBe('/dashboard');
    cleanup();
    await renderSignIn('/chapters/c1?subchapter=x');
    expect((await screen.findByTestId('where')).textContent).toBe('/chapters/c1?subchapter=x');
  });

  // Replacing /sign-in: Back from Keycloak goes to the page the person came from.
  it('R54: an anonymous visitor who came from the landing page is sent to Keycloak with the overview as the way back', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const setup = await freshAuth(null);
    const { SignInPage } = await import('../../src/auth/SignInPage');
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/sign-in?return=%2F']}>
          <Routes>
            <Route path="/sign-in" element={<SignInPage />} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>,
    );
    await act(() => setup.client.restore());
    await vi.waitFor(() => expect(setup.environment.replace).toHaveBeenCalledWith('https://kc/auth?mode=redirect'));
    expect(setup.environment.navigate).not.toHaveBeenCalled();
    expect(setup.port.signinUrl).toHaveBeenLastCalledWith({ returnTo: '/dashboard', mode: 'redirect' });
  });
});
