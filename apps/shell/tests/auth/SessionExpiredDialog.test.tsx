// @vitest-environment jsdom
// #64 / W10 Done: an expired sign-in in the middle of a form → re-login in a dialog without navigation; the field keeps
// what the user typed and the refused request is sent again after the re-login.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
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
  // DEVCR-V4 MINOR-5: the dialog and notice load their @mish/ui modules lazily; compile them once up front so the
  // first findByRole does not race a cold transform under a loaded machine (turbo runs every package at once).
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/button'), import('@mish/ui/notification')]);
}, 60_000);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const shell = (key: string) => i18n.t(key, { ns: 'shell' });

async function setup(reloginAs = 'alice', { protectedPage = false } = {}) {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const fetchMock = vi.fn<typeof fetch>();
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const setup = await freshAuth(tokensFor('alice', ['teacher']));
  const { authFetch } = setup.auth;
  const { SessionExpiredDialog } = await import('../../src/auth/SessionExpiredDialog');
  const { RequireRole } = await import('../../src/auth/RequireRole');
  setup.port.completeSignin.mockResolvedValueOnce({ tokens: tokensFor('alice', ['teacher']), returnTo: '/' });
  await setup.client.restore();
  setup.port.completeSignin.mockResolvedValueOnce({ tokens: tokensFor(reloginAs, ['teacher']), returnTo: '/' });

  const results: number[] = [];
  function DraftForm() {
    const [text, setText] = useState('');
    const save = () =>
      void authFetch('/api/chapters/c1', { method: 'PUT', body: text }).then((r) => results.push(r.status));
    return (
      <form onSubmit={(e) => (e.preventDefault(), save())}>
        <label>
          Text
          <textarea value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <button type="submit">Uložit</button>
      </form>
    );
  }
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={['/chapters/c1/edit']}>
        {protectedPage ? (
          <RequireRole role="teacher">
            <DraftForm />
          </RequireRole>
        ) : (
          <DraftForm />
        )}
      </MemoryRouter>
      <SessionExpiredDialog />
    </I18nextProvider>,
  );
  return { ...setup, fetchMock, results };
}

describe('session expired mid-form (#64)', () => {
  it('dialog over the form, re-login in a popup, the text stays and the save is repeated', async () => {
    const { fetchMock, results, environment } = await setup();
    const field = screen.getByLabelText('Text') as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: 'Rozepsaný odstavec o lebce' } });
    fireEvent.click(screen.getByRole('button', { name: 'Uložit' }));

    const dialog = await screen.findByRole('alertdialog', {}, { timeout: 10_000 });
    expect(dialog.textContent).toContain(shell('session.expiredTitle'));
    expect(results).toEqual([]); // the save waits, it has not failed
    await act(async () => fireEvent.click(screen.getByRole('button', { name: shell('session.signInAgain') })));

    await vi.waitFor(() => expect(results).toEqual([200]));
    await expect(environment.popupSignin.mock.calls[0]![0]).resolves.toBe('https://kc/auth?mode=popup');
    expect(environment.navigate).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]![1]?.body).toBe('Rozepsaný odstavec o lebce');
    expect((screen.getByLabelText('Text') as HTMLTextAreaElement).value).toBe('Rozepsaný odstavec o lebce');
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('a failed popup keeps the dialog with a hint; closing it keeps the text and the save ends with 401', async () => {
    const { results, environment } = await setup();
    environment.popupSignin.mockRejectedValueOnce(new Error('popup blocked'));
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'koncept' } });
    fireEvent.click(screen.getByRole('button', { name: 'Uložit' }));
    await screen.findByRole('alertdialog', {}, { timeout: 10_000 });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: shell('session.signInAgain') })));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', shell('session.failed'));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: shell('session.later') })));
    await vi.waitFor(() => expect(results).toEqual([401]));
    expect((screen.getByLabelText('Text') as HTMLTextAreaElement).value).toBe('koncept');
  });

  const forbidSiteData = () =>
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
  const why = () => `${shell('signIn.blockedText')} ${shell('signIn.blockedHint')}`;
  const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole('button', { name })));

  it('site data forbidden meanwhile: the dialog says so and what to do, and opens no window', async () => {
    const { results, environment } = await setup();
    const blocked = forbidSiteData();
    fireEvent.click(screen.getByRole('button', { name: 'Uložit' }));
    await screen.findByRole('alertdialog', {}, { timeout: 10_000 });
    expect(screen.getByRole('alert').textContent).toBe(why());
    await press(shell('session.signInAgain'));
    expect(environment.popupSignin).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(why());
    // Allowed again: the same button signs in.
    blocked.mockRestore();
    await press(shell('session.signInAgain'));
    await vi.waitFor(() => expect(results).toEqual([200]));
  });

  it('site data forbidden after the dialog opened: the press says why', async () => {
    const { environment } = await setup();
    fireEvent.click(screen.getByRole('button', { name: 'Uložit' }));
    await screen.findByRole('alertdialog', {}, { timeout: 10_000 });
    expect(screen.queryByRole('alert')).toBeNull();
    forbidSiteData();
    await press(shell('session.signInAgain'));
    expect(screen.getByRole('alert').textContent).toBe(why());
    expect(environment.popupSignin).not.toHaveBeenCalled();
  });

  it('DEVCR-V4 MINOR-3: on a protected page with the popup blocked, "Later" keeps the page and the form; an inline prompt signs in again', async () => {
    const { results, environment, client } = await setup('alice', { protectedPage: true });
    environment.popupSignin.mockRejectedValueOnce(new Error('popup blocked'));
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'koncept učitelky' } });
    fireEvent.click(screen.getByRole('button', { name: 'Uložit' }));
    await screen.findByRole('alertdialog', {}, { timeout: 10_000 });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: shell('session.signInAgain') })));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', shell('session.failed'));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: shell('session.later') })));
    await vi.waitFor(() => expect(results).toEqual([401]));
    // The dialog stays closed, no redirect to Keycloak, the form is still mounted with its text, and the page offers
    // the re-login inline.
    await vi.waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(environment.navigate).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Text') as HTMLTextAreaElement).value).toBe('koncept učitelky');
    const again = await screen.findByRole('button', { name: shell('session.signInAgain') }, { timeout: 10_000 });
    expect(screen.getByText(shell('session.dismissedText'))).toBeTruthy();
    await act(async () => fireEvent.click(again));
    await vi.waitFor(() => expect(client.getState().status).toBe('signed-in'));
    expect(screen.queryByText(shell('session.dismissedText'))).toBeNull();
    expect((screen.getByLabelText('Text') as HTMLTextAreaElement).value).toBe('koncept učitelky');
  });
});
