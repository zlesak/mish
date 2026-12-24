// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth } from '../auth';
import { loadI18n, remote } from '../render';

let i18n: I18n;
let auth: ReturnType<typeof fakeAuth>;
const fetchSpy = vi.fn(async () => new Response('{}', { status: 500 }));

beforeAll(async () => {
  auth = fakeAuth(null);
  await auth.restore(); // no Keycloak session: anonymous
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => cleanup());

describe('anonymous visitor (models are for signed-in users, permissions.yaml)', () => {
  it.each(['/models', '/models/665f1c2ab4a3e21f9c0d1e7a'])(
    '%s: the page with its h1 and a sign-in notice, and no API request',
    async (path) => {
      fetchSpy.mockClear();
      render(remote(i18n, path));
      expect(await screen.findByText(i18n.t('models:signIn.title'))).toBeTruthy();
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it('the sign-in button starts the sign-in through @mish/auth and comes back to the same URL', async () => {
    window.history.pushState(null, '', '/models?q=femur');
    render(remote(i18n, '/models?q=femur'));
    await userEvent.click(await screen.findByRole('button', { name: i18n.t('models:signIn.button') }));
    await vi.waitFor(() => expect(auth.navigate).toHaveBeenCalled());
    expect(auth.port.signinUrl).toHaveBeenLastCalledWith({ returnTo: '/models?q=femur', mode: 'redirect' });
  });

  it('a sign-in that does not start goes to /sign-in, which says so', async () => {
    window.history.pushState(null, '', '/models?q=femur');
    auth.port.signinUrl.mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(remote(i18n, '/models?q=femur'));
    await userEvent.click(await screen.findByRole('button', { name: i18n.t('models:signIn.button') }));
    await vi.waitFor(() => expect(auth.navigate).toHaveBeenLastCalledWith('/sign-in?return=%2Fmodels%3Fq%3Dfemur'));
  });
});
