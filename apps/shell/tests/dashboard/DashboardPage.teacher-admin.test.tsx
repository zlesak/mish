// @vitest-environment jsdom
import { Suspense, type ComponentType } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { chapter, fakeApi, json, page } from './fake-api';

// NAV-033: an administrator who also teaches has the tasks first and the teacher's overview under them. One persona per
// file (@mish/auth is one module graph per page).
let i18n: I18n;
let Dashboard: ComponentType;
const empty = () => json(page([]));
const api = fakeApi({
  '/api/chapters': (url) =>
    url.searchParams.has('hasIssues')
      ? json(page([chapter('c9', 'Cizí kapitola', { issueCount: 1, ownerName: 'Dana D.' })]))
      : empty(),
  '/api/quizzes': empty,
  '/api/results': empty,
  '/api/courses': empty,
});

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
  const setup = await freshAuth(tokensFor('both-sub', ['student', 'teacher', 'admin'], 'Both'));
  vi.stubGlobal('fetch', api.spy);
  ({ default: Dashboard } = await import('../../src/dashboard/DashboardPage'));
  await act(() => setup.client.restore());
});
afterEach(cleanup);

describe('overview of an administrator who teaches (NAV-033)', () => {
  it("has the tasks, then the teacher's blocks, and says whose a problem is", async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter initialEntries={['/dashboard']}>
            <Suspense fallback={null}>
              <Dashboard />
            </Suspense>
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(screen.queryAllByText(/Načítám/)).toHaveLength(0));
    const titles = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(titles).toEqual(
      ['admin', 'attention', 'drafts', 'submitted', 'courses'].map((key) => i18n.t(`dashboard:${key}.title`)),
    );
    const attention = screen.getByRole('region', { name: i18n.t('dashboard:attention.title') });
    expect(within(attention).getByText(/Vlastník: Dana D\./)).toBeTruthy();
    expect(api.requests('/api/attempts/mine')).toHaveLength(0);
  });
});
