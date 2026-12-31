// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configureAuth } from '@mish/auth';
import { createI18n, type I18n } from '@mish/i18n';
import { fakeKeycloak } from './auth';

// Any render error of the app below Root (here: App itself throws).
vi.mock('../src/App', () => ({
  App: () => {
    throw new Error('render failed');
  },
}));
const { Root } = await import('../src/Root');

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  configureAuth({ authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' }, fakeKeycloak(null).environment);
});

afterEach(cleanup);

describe('Root', () => {
  it('a render error anywhere in the shell leaves the catalog error page with an h1 and a way home', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<Root i18n={i18n} queryClient={new QueryClient()} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(i18n.t('error.title', { ns: 'shell' }));
    expect(screen.getByRole('link').getAttribute('href')).toBe('/');
  });
});
