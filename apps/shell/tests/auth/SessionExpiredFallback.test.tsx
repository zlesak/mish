// @vitest-environment jsdom
// #713: the session ended and the files of the dialog (or notice) do not arrive: the person can still sign in again.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';

/** What an import of the dialog's code waits for; replaced by each test. */
const files = vi.hoisted(() => ({ arrive: async (): Promise<void> => undefined }));
for (const name of ['dialog', 'notification', 'button'] as const) {
  vi.doMock(`@mish/ui/${name}`, async () => {
    await files.arrive();
    return vi.importActual(`@mish/ui/${name}`);
  });
}

const missing = () => Promise.reject(Object.assign(new Error('Loading chunk 7 failed'), { name: 'ChunkLoadError' }));
const hanging = () => new Promise<void>(() => undefined);

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
});
beforeEach(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const shell = (key: string) => i18n.t(key, { ns: 'shell' });
const button = (key: string) => screen.getByRole('button', { name: shell(key) });

async function setup({ protectedPage = false } = {}) {
  const fetchMock = vi.fn<typeof fetch>();
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const fake = await freshAuth(tokensFor('alice', ['teacher']));
  const { SessionExpiredDialog } = await import('../../src/auth/SessionExpiredDialog');
  const { RequireRole } = await import('../../src/auth/RequireRole');
  await fake.client.restore();
  const results: number[] = [];
  const save = () =>
    void fake.auth.authFetch('/api/chapters/c1', { method: 'PUT' }).then((r) => results.push(r.status));
  const page = (
    <button type="button" onClick={save}>
      Uložit
    </button>
  );
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>{protectedPage ? <RequireRole role="teacher">{page}</RequireRole> : page}</MemoryRouter>
      <SessionExpiredDialog />
    </I18nextProvider>,
  );
  const saveAndExpire = async () => {
    const save = screen.getByRole('button', { name: 'Uložit' });
    save.focus();
    await act(async () => fireEvent.click(save));
  };
  return { ...fake, results, saveAndExpire };
}

describe('session expired and the dialog does not load (#713)', () => {
  it('a failed load: a plain alertdialog; signing in repeats the waiting save', async () => {
    files.arrive = missing;
    const { results, saveAndExpire, environment } = await setup();
    await saveAndExpire();
    const dialog = await screen.findByRole('alertdialog', { name: shell('session.expiredTitle') });
    expect(dialog.textContent).toContain(shell('session.expiredText'));
    expect(results).toEqual([]);
    environment.popupSignin.mockRejectedValueOnce(new Error('popup blocked'));
    await act(async () => fireEvent.click(button('session.signInAgain')));
    expect(screen.getByRole('alert').textContent).toBe(shell('session.failed'));
    await act(async () => fireEvent.click(button('session.signInAgain')));
    await vi.waitFor(() => expect(results).toEqual([200]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each([
    ['"Později"', () => fireEvent.click(button('session.later'))],
    // Escape of a modal dialog closes it natively; jsdom only has the event that follows.
    ['Escape', () => fireEvent(screen.getByRole('alertdialog'), new Event('close'))],
  ])('%s ends the waiting save with 401 and gives the keyboard back', async (_, close) => {
    files.arrive = missing;
    const { results, saveAndExpire } = await setup();
    await saveAndExpire();
    await screen.findByRole('alertdialog');
    screen.getByRole<HTMLButtonElement>('button', { name: shell('session.later') }).focus();
    await act(async () => close());
    await vi.waitFor(() => expect(results).toEqual([401]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Uložit' }));
  });

  it('a hanging load counts as failed after five seconds; the dialog takes over when it arrives', async () => {
    let arrive: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (arrive = resolve));
    files.arrive = () => gate;
    const { results, saveAndExpire } = await setup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await saveAndExpire();
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1_100));
    expect(screen.getByRole('alertdialog').tagName).toBe('DIALOG');
    vi.useRealTimers();
    await act(async () => arrive());
    await vi.waitFor(() => expect(screen.getByRole('alertdialog').tagName).not.toBe('DIALOG'), { timeout: 10_000 });
    await act(async () => fireEvent.click(button('session.signInAgain')));
    await vi.waitFor(() => expect(results).toEqual([200]));
  });

  it('the next request after closing loads again and shows the dialog', async () => {
    files.arrive = missing;
    const { results, saveAndExpire } = await setup();
    await saveAndExpire();
    await screen.findByRole('alertdialog');
    await act(async () => fireEvent.click(button('session.later')));
    files.arrive = async () => undefined;
    await saveAndExpire();
    await vi.waitFor(() => expect(screen.getByRole('alertdialog').tagName).not.toBe('DIALOG'), { timeout: 10_000 });
    expect(results).toEqual([401]);
  });

  it.each([
    ['failed', missing],
    ['hanging', hanging],
  ])('the inline notice offers the sign-in also with a %s load', async (_, load) => {
    files.arrive = load;
    const { client, saveAndExpire } = await setup({ protectedPage: true });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await saveAndExpire();
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    await act(async () => fireEvent.click(button('session.later')));
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    expect(screen.getByRole('alert').textContent).toContain(shell('session.dismissedText'));
    await act(async () => fireEvent.click(button('session.signInAgain')));
    await vi.waitFor(() => expect(client.getState().status).toBe('signed-in'));
    expect(screen.queryByText(shell('session.dismissedText'))).toBeNull();
  });
});
