// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth } from '../auth';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PageLoading (#483)', () => {
  it('is marked data-loading, so e2e settle() waits past it, and its status is not under aria-busy', async () => {
    const setup = await freshAuth(null);
    const { PageLoading } = await import('../../src/layout/PageLoading');
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/dashboard']}>
          <PageLoading />
        </MemoryRouter>
      </I18nextProvider>,
    );
    await act(() => setup.client.restore());
    const loading = i18n.t('remote.loading', { ns: 'shell' });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(loading);
    // #667: the header stays and the content is a skeleton; the heading is there for assistive technology only.
    expect(screen.getByRole('heading', { level: 1 }).className).toContain('visuallyHidden');
    // The page's own: the header has a region of its menu.
    const status = within(screen.getByRole('main')).getByRole('status');
    expect(status.textContent).toBe(loading);
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(container.querySelectorAll('[data-loading]')).toHaveLength(1);
    expect(screen.getByRole('main').contains(status)).toBe(true);
    expect(screen.getByRole('banner')).toBeDefined();
  });

  it.each(['page', 'part'])(
    'says that a %s takes long by changing the text of the region it already had',
    async (kind) => {
      const { LoadingStatus, PageLoading } = await import('../../src/layout/PageLoading');
      vi.useFakeTimers();
      const loading = i18n.t('remote.loading', { ns: 'shell' });
      render(
        <I18nextProvider i18n={i18n}>
          <MemoryRouter initialEntries={['/help']}>
            {kind === 'page' ? <PageLoading /> : <LoadingStatus text={loading} />}
          </MemoryRouter>
        </I18nextProvider>,
      );
      const status = screen.getAllByRole('status').find((node) => node.textContent === loading)!;
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(status.isConnected).toBe(true);
      expect(status.textContent).toBe(i18n.t('common:lazySlow'));
      expect(status.closest('[aria-busy="true"]')).toBeNull();
    },
  );

  it('after the step was said (#821) its page does not say it again, and still says that it takes long', async () => {
    const { PageLoading } = await import('../../src/layout/PageLoading');
    vi.useFakeTimers();
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/help']}>
          <PageLoading said />
        </MemoryRouter>
      </I18nextProvider>,
    );
    const status = within(screen.getByRole('main')).getByRole('status');
    expect(status.textContent).toBe('');
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(status.textContent).toBe(i18n.t('common:lazySlow'));
  });

  it('AuthPending, the stand-in while the session is restored, is marked data-loading too', async () => {
    const setup = await freshAuth(null);
    const { AuthPending } = await import('../../src/auth/AuthPending');
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/profile']}>
          <AuthPending text="Ověřuji přihlášení…" />
        </MemoryRouter>
      </I18nextProvider>,
    );
    await act(() => setup.client.restore());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Ověřuji přihlášení…');
    const status = within(screen.getByRole('main')).getByRole('status');
    expect(status.hasAttribute('data-loading')).toBe(true);
    expect(status.closest('[aria-busy="true"]')).toBeNull();
  });
});
