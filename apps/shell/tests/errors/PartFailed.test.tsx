// @vitest-environment jsdom
// Lazy parts of the shell that do not load: the header and the rest of the page stay, and a reload is offered.
import { Suspense } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { configureAuth } from '@mish/auth';
import { lazyOr, PartFailed } from '../../src/errors/PartFailed';
import { App } from '../../src/App';
import { markRetry, takeRetryMark } from '../../src/errors/retry';
import { fakeKeycloak } from '../auth';

const reportBoundaryError = vi.hoisted(() => vi.fn());
vi.mock('../../src/observability/rum', () => ({ reportBoundaryError }));
vi.mock('../../src/docs/DocsRoutes', () => {
  throw new Error('Loading chunk 3 failed.');
});

let i18n: I18n;
const t = (key: string) => i18n.t(`shell:${key}`);
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  configureAuth({ authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' }, fakeKeycloak(null).environment);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function reloads() {
  const reload = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs every caught error.
  vi.stubGlobal('location', Object.assign(new URL('https://app/help'), { reload }));
  return reload;
}

describe('a lazy part of the shell that does not load', () => {
  const app = () =>
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/help']}>
          <App />
        </MemoryRouter>
      </I18nextProvider>,
    );

  it('#993: a page that did not load shows the code reported with it', async () => {
    reloads();
    app();
    await waitFor(() => expect(document.querySelector('code')).not.toBeNull(), { timeout: 5000 });
    expect(reportBoundaryError).toHaveBeenLastCalledWith(
      expect.any(Error),
      document.querySelector('code')!.textContent,
    );
  });

  it('#667: the page is the error template: the heading has the focus, the retry is the main way out', async () => {
    reloads();
    app();
    const heading = await screen.findByRole('heading', { level: 1, name: t('remote.failedTitle') });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByRole('button', { name: t('error.retry') }).className).toContain('primary');
  });

  it('#667: the retry reloads and leaves a note in the history entry, so the content gets the focus then', async () => {
    const reload = reloads();
    window.history.replaceState({ kept: 1 }, '');
    app();
    fireEvent.click(await screen.findByRole('button', { name: t('error.retry') }));
    expect(reload).toHaveBeenCalledOnce();
    expect(takeRetryMark()).toBe(true);
    // Read once; what else the entry holds stays.
    expect(takeRetryMark()).toBe(false);
    expect(window.history.state).toEqual({ kept: 1 });
  });

  it('#667: a page opened by such a retry moves the focus to the content', async () => {
    markRetry();
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/info']}>
          <App />
        </MemoryRouter>
      </I18nextProvider>,
    );
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('main')));
  });

  it('#993: without a connection the page says so, and the retry does not reload', async () => {
    const reload = reloads();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    app();
    expect(await screen.findByRole('heading', { level: 1, name: t('offline.title') })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(t('offline.text'));
    fireEvent.click(screen.getByRole('button', { name: t('error.retry') }));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText(t('offline.still'))).toBeTruthy();
    // Nothing the administrator could find: no code.
    expect(document.querySelector('code')).toBeNull();
  });

  it('#667: a part with a name says which one did not load', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <PartFailed name="Moje studium" />
      </I18nextProvider>,
    );
    expect(screen.getByRole('alert').textContent).toBe(i18n.t('shell:remote.partFailed', { part: 'Moje studium' }));
    expect(screen.getByRole('alert').textContent).toContain('Moje studium');
  });

  it('a page: the template stays, the message offers a reload', async () => {
    const reload = reloads();
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/help']}>
          <App />
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect((await screen.findByRole('alert')).textContent).toBe(t('remote.failedText'));
    expect(screen.getByRole('heading', { level: 1, name: t('remote.failedTitle') })).toBeDefined();
    expect(screen.getByRole('contentinfo')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: t('error.retry') }));
    expect(reload).toHaveBeenCalledOnce();
  });

  it('a page reached by a save says that the changes are saved (#716)', async () => {
    reloads();
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[{ pathname: '/help', state: { savedAt: Date.now() - 130_000 } }]}>
          <App />
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect((await screen.findByRole('alert')).textContent).toBe(t('remote.failedSaved'));
    expect(t('remote.failedSaved')).not.toBe('remote.failedSaved');
  });

  it('the same entry opened much later says nothing about a save (#716)', async () => {
    reloads();
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[{ pathname: '/help', state: { savedAt: Date.now() - 3_600_000 } }]}>
          <App />
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect((await screen.findByRole('alert')).textContent).toBe(t('remote.failedText'));
  });

  it('a part of a page: the message stands where it would be', async () => {
    const reload = reloads();
    const Part = lazyOr<object>(() => Promise.reject(new Error('chunk')), PartFailed);
    render(
      <I18nextProvider i18n={i18n}>
        <p>the rest</p>
        <Suspense fallback={null}>
          <Part />
        </Suspense>
      </I18nextProvider>,
    );
    expect((await screen.findByRole('alert')).textContent).toBe(t('remote.failed'));
    expect(screen.getByText('the rest')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: t('error.retry') }));
    expect(reload).toHaveBeenCalledOnce();
    expect(reportBoundaryError).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'chunk' }), undefined);
  });
});
