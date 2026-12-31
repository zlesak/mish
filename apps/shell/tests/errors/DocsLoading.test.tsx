// @vitest-environment jsdom
// #716: the documentation's code that neither arrives nor fails: after a while the placeholder page offers a reload.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { configureAuth } from '@mish/auth';
import { App } from '../../src/App';
import { fakeKeycloak } from '../auth';

vi.mock('../../src/docs/DocsRoutes', () => new Promise(() => undefined));

let i18n: I18n;
const t = (key: string) => i18n.t(`shell:${key}`);
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  configureAuth({ authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' }, fakeKeycloak(null).environment);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the documentation on its way', () => {
  it('#716: offers a reload once loading takes long', async () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    vi.stubGlobal('location', Object.assign(new URL('https://app/help'), { reload }));
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/help']}>
          <App />
        </MemoryRouter>
      </I18nextProvider>,
    );
    await act(() => vi.advanceTimersByTimeAsync(9_000));
    expect(within(screen.getByRole('main')).getByRole('status').textContent).toBe(t('remote.loading'));
    expect(screen.queryByRole('button', { name: t('error.retry') })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByText(i18n.t('common:lazySlow'))).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: t('error.retry') }));
    expect(reload).toHaveBeenCalledOnce();
  });
});
