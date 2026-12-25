// @vitest-environment jsdom
// #713: the session ended and the files of the dialog (or notice) do not arrive: the person can still sign in again.
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { createElement, type ComponentType } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';

/** What an import of the dialog's code waits for; replaced by each test. `broken` = it arrives half built. */
const files = vi.hoisted(() => ({ arrive: async (): Promise<void> => undefined, broken: false }));
/** Registered anew for each test: a mock that has loaded once stays loaded. */
function mockParts() {
  for (const name of ['dialog', 'notification', 'button'] as const) {
    vi.doMock(`@mish/ui/${name}`, async () => {
      await files.arrive();
      const actual = await vi.importActual<Record<string, ComponentType<object>>>(`@mish/ui/${name}`);
      if (name !== 'dialog') return actual;
      const Dialog = (props: object) => {
        if (files.broken) throw new Error('half built');
        return createElement(actual['Dialog']!, props);
      };
      return { ...actual, Dialog };
    });
  }
}

const missing = () => Promise.reject(Object.assign(new Error('Loading chunk 7 failed'), { name: 'ChunkLoadError' }));
const hanging = () => new Promise<void>(() => undefined);

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
const showModal = vi.fn();
beforeEach(() => {
  mockParts();
  files.broken = false;
  showModal.mockClear();
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    showModal();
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
    // Modal, and neither made inert nor robbed of the focus by a dialog of the page; counted as an open one.
    expect(showModal).toHaveBeenCalledOnce();
    expect(dialog.getAttribute('data-react-aria-top-layer')).toBe('true');
    expect(dialog.getAttribute('data-mish-dialog')).toBe('');
    // At the top, so that a small screen shows the title first.
    expect(document.activeElement).toBe(dialog);
    expect(results).toEqual([]);
    environment.popupSignin.mockRejectedValueOnce(new Error('popup blocked'));
    await act(async () => fireEvent.click(button('session.signInAgain')));
    expect(screen.getByRole('alert').textContent).toBe(shell('session.failed'));
    await act(async () => fireEvent.click(button('session.signInAgain')));
    await vi.waitFor(() => expect(results).toEqual([200]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a second press while the sign-in runs opens no second window', async () => {
    files.arrive = missing;
    const { saveAndExpire, environment } = await setup();
    await saveAndExpire();
    await screen.findByRole('alertdialog');
    environment.popupSignin.mockReturnValue(new Promise(() => undefined));
    await act(async () => fireEvent.click(button('session.signInAgain')));
    expect(screen.getByRole('status').textContent).toBe(shell('session.signingIn'));
    await act(async () => fireEvent.click(button('session.signingIn')));
    expect(environment.popupSignin).toHaveBeenCalledOnce();
  });

  it('a dialog that arrives half built gives way to the plain one', async () => {
    files.arrive = async () => undefined;
    files.broken = true;
    const { results, saveAndExpire } = await setup();
    await saveAndExpire();
    const dialog = await screen.findByRole('alertdialog', {}, { timeout: 10_000 });
    expect(dialog.tagName).toBe('DIALOG');
    await act(async () => fireEvent.click(button('session.signInAgain')));
    await vi.waitFor(() => expect(results).toEqual([200]));
  });

  // A guided tour under the dialog takes Escape on the document and cancels the browser's own closing.
  it('Escape closes the plain dialog, and what listens on the page does not hear it', async () => {
    files.arrive = missing;
    const { results, saveAndExpire } = await setup();
    await saveAndExpire();
    const dialog = await screen.findByRole('alertdialog');
    const page = vi.fn((event: KeyboardEvent) => event.preventDefault());
    document.addEventListener('keydown', page);
    await act(async () => fireEvent.keyDown(dialog, { key: 'Escape' }));
    document.removeEventListener('keydown', page);
    expect(page).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await vi.waitFor(() => expect(results).toEqual([401]));
  });

  it.each([
    ['"Později"', () => fireEvent.click(button('session.later'))],
    // The browser can close a modal dialog by itself; jsdom only has the event that follows.
    ['a closing by the browser', () => fireEvent(screen.getByRole('alertdialog'), new Event('close'))],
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

  // A swap under the person's hands would lose the focus to return to.
  it('a hanging load counts as failed after five seconds; the plain dialog stays, the next one is the proper', async () => {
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
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(screen.getByRole('alertdialog').tagName).toBe('DIALOG');
    await act(async () => fireEvent.click(button('session.later')));
    await saveAndExpire();
    expect(screen.getByRole('alertdialog').tagName).not.toBe('DIALOG');
    await act(async () => fireEvent.click(button('session.signInAgain')));
    await vi.waitFor(() => expect(results).toEqual([401, 200]));
  });

  it('after a failed load, the next request loads again and shows the proper dialog', async () => {
    files.arrive = missing;
    const { results, saveAndExpire } = await setup();
    await saveAndExpire();
    await screen.findByRole('alertdialog');
    await act(async () => fireEvent.click(button('session.later')));
    files.arrive = async () => undefined;
    await saveAndExpire();
    const dialog = await screen.findByRole('alertdialog', {}, { timeout: 10_000 });
    expect(dialog.tagName).not.toBe('DIALOG');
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

describe('loading the parts of the re-login (#713)', () => {
  const chunk = () => Object.assign(new Error('Loading chunk 7 failed'), { name: 'ChunkLoadError' });
  const hook = async (load: () => Promise<object>) => {
    const { useSessionParts } = await import('../../src/auth/useSessionParts');
    return renderHook(({ wanted }) => useSessionParts(wanted, load, 'parts'), { initialProps: { wanted: true } });
  };

  // Without this the real build never loads the module again: the federation runtime keeps the rejected load.
  it('a failed load is noted, so that a rejected shared module is asked for again', async () => {
    const share: { loading?: Promise<unknown> } = { loading: Promise.reject(chunk()) };
    share.loading!.catch(() => undefined);
    vi.stubGlobal('__FEDERATION__', { __SHARE__: { shell: { default: { dialog: { '1.0.0': share } } } } });
    await hook(() => Promise.reject(chunk()));
    await vi.waitFor(() => expect(share.loading).toBeUndefined());
  });

  it.each([
    ['the time limit passes', hanging],
    ['the load fails', () => new Promise((_, reject) => setTimeout(() => reject(chunk()), 6_000))],
  ])('once no longer wanted, nothing counts as missing when %s later', async (_, load) => {
    vi.useFakeTimers();
    const { result, rerender } = await hook(load as () => Promise<object>);
    rerender({ wanted: false });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(result.current.missing).toBe(false);
  });
});
