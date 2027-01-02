// @vitest-environment jsdom
// /people, a person's page and the summary of use are the admin's alone (#1061, AUTH-028, AN-071): the shell's own routes with its own guard.
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';

// A fresh @mish/auth and application per test: the first import can take seconds on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'people', 'usage', 'study', 'tour'] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(path: string, role: 'student' | 'teacher' | 'admin') {
  const setup = await freshAuth(tokensFor(`${role}-sub`, [role], role));
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 404 }));
  const { App } = await import('../../src/App');
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  await act(() => setup.client.restore());
}

const heading = (name: string) => screen.findByRole('heading', { level: 1, name }, { timeout: 10_000 });

describe.each(['/people', '/people/alice-sub', '/use-summary'])('%s', (path) => {
  it.each(['student', 'teacher'] as const)('a %s gets the 403 page', async (role) => {
    await open(path, role);
    expect(await heading(i18n.t('forbidden.title', { ns: 'shell' }))).toBeTruthy();
  });

  it('the admin gets the page', async () => {
    await open(path, 'admin');
    const title =
      { '/people': 'people:search.title', '/use-summary': 'usage:title' }[path] ?? 'people:person.unknown.title';
    expect(await heading(i18n.t(title))).toBeTruthy();
  });
});
