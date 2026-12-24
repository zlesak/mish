// @vitest-environment jsdom
// Lazy parts of the shell that do not load: the header and the rest of the page stay, and a reload is offered.
import { Suspense } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { configureAuth } from '@mish/auth';
import { lazyOr, PartFailed } from '../../src/errors/PartFailed';
import { App } from '../../src/App';
import { fakeKeycloak } from '../auth';

const reportBoundaryError = vi.hoisted(() => vi.fn());
vi.mock('../../src/observability/rum', () => ({ reportBoundaryError }));
vi.mock('../../src/docs/DocsRoutes', () => {
  throw new Error('Loading chunk 3 failed.');
});

let i18n: I18n;
const t = (key: string) => i18n.t(`shell:${key}`);
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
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
  it('a page: the template stays, the message offers a reload', async () => {
    const reload = reloads();
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/help']}>
          <App />
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect((await screen.findByRole('alert')).textContent).toBe(t('remote.failed'));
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
    expect((await screen.findByRole('alert')).textContent).toBe(t('remote.failed'));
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
    expect(reportBoundaryError).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'chunk' }));
  });
});
