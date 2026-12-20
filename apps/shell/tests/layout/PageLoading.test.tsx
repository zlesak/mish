// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth } from '../auth';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
});
afterEach(() => cleanup());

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
    const status = screen.getByRole('status');
    expect(status.textContent).toBe(loading);
    expect(status.hasAttribute('data-loading')).toBe(true);
    expect(container.querySelectorAll('[data-loading]')).toHaveLength(1);
    expect(screen.getByRole('main').contains(status)).toBe(true);
    expect(status.closest('[aria-busy="true"]')).toBeNull();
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
    const status = screen.getByRole('status');
    expect(status.hasAttribute('data-loading')).toBe(true);
    expect(status.closest('[aria-busy="true"]')).toBeNull();
  });
});
