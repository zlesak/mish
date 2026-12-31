// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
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

async function renderGuarded(user: ReturnType<typeof tokensFor> | null, role: 'teacher' | 'admin' = 'teacher') {
  const setup = await freshAuth(user);
  const { RequireRole } = await import('../../src/auth/RequireRole');
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <RequireRole role={role}>
          <p>teacher page</p>
        </RequireRole>
      </MemoryRouter>
    </I18nextProvider>,
  );
  return setup;
}

const h1 = () => screen.getByRole('heading', { level: 1 }).textContent;

describe('RequireRole (shell guard for remotes)', () => {
  it('while the session is restored: a pending page, nothing protected, no redirect yet', async () => {
    const { environment } = await renderGuarded(null);
    expect(h1()).toBe(i18n.t('auth.checking', { ns: 'shell' }));
    expect(screen.queryByText('teacher page')).toBeNull();
    // #993: no request was refused, so no code; and no bare number of an HTTP state.
    expect(document.querySelector('code')).toBeNull();
    expect(screen.queryByText('403')).toBeNull();
    expect(environment.navigate).not.toHaveBeenCalled();
  });

  // Replacing: Back from Keycloak goes to where the person came from, not to the page that sends them there again.
  it('anonymous: straight to Keycloak with this page as returnTo, no way back to the guard', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    window.history.replaceState(null, '', '/models/new?x=1');
    const { client, environment, port } = await renderGuarded(null);
    await act(() => client.restore());
    expect(h1()).toBe(i18n.t('signIn.redirecting', { ns: 'shell' }));
    await vi.waitFor(() => expect(environment.replace).toHaveBeenCalledWith('https://kc/auth?mode=redirect'));
    expect(port.signinUrl).toHaveBeenLastCalledWith({ returnTo: '/models/new?x=1', mode: 'redirect' });
    expect(environment.replace).toHaveBeenCalledTimes(1);
    expect(environment.navigate).not.toHaveBeenCalled();
  });

  it('anonymous and Keycloak unreachable: the SERVICE_UNAVAILABLE text instead of waiting', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { client, port } = await renderGuarded(null);
    port.signinUrl.mockRejectedValue(new Error('discovery failed'));
    await act(() => client.restore());
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      i18n.t('SERVICE_UNAVAILABLE', { ns: 'errors' }),
    );
  });

  it('#993: a student: the page of a missing role says who is signed in and how to get the role (#64)', async () => {
    const { client } = await renderGuarded(tokensFor('bart', ['student']));
    await act(() => client.restore());
    expect(h1()).toBe(i18n.t('forbidden.title', { ns: 'shell' }));
    const text = i18n.t('forbidden.text', { ns: 'shell', name: 'bart', roles: 'Student' });
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByText(i18n.t('forbidden.hint', { ns: 'shell' }))).toBeTruthy();
    expect(screen.queryByText('teacher page')).toBeNull();
  });

  it("#993: the advice about the teacher's role is not given for another role", async () => {
    const { client } = await renderGuarded(tokensFor('alice', ['teacher']), 'admin');
    await act(() => client.restore());
    expect(h1()).toBe(i18n.t('forbidden.title', { ns: 'shell' }));
    expect(screen.queryByText(i18n.t('forbidden.hint', { ns: 'shell' }))).toBeNull();
  });

  it('a teacher: the page', async () => {
    const { client } = await renderGuarded(tokensFor('alice', ['teacher', 'student']));
    await act(() => client.restore());
    expect(screen.getByText('teacher page')).toBeTruthy();
  });
});
