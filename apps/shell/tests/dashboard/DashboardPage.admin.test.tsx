// @vitest-environment jsdom
import { Suspense, type ComponentType } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { fakeApi, json, page, studySummary } from './fake-api';

// AN-6, AN-012: an admin (not a teacher) gets the student's overview but has no learning records, so "Moje studium" is
// neither shown nor asked for (five calls, as before). One persona per file (@mish/auth is one module graph per page).
let i18n: I18n;
let Dashboard: ComponentType;
const empty = () => json(page([]));
const api = fakeApi({
  '/api/chapters/reading-progress': empty,
  '/api/attempts/mine': () => json([]),
  '/api/quizzes': empty,
  '/api/results': empty,
  '/api/chapters': empty,
  '/api/analytics/me/summary': () => json(studySummary()),
  '/api/courses': empty,
});

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
  const setup = await freshAuth(tokensFor('admin-sub', ['admin'], 'Admin'));
  vi.stubGlobal('fetch', api.spy);
  ({ default: Dashboard } = await import('../../src/dashboard/DashboardPage'));
  await act(() => setup.client.restore());
});
afterEach(() => {
  cleanup();
  api.spy.mockClear();
});

describe('admin overview: no Moje studium (AN-6)', () => {
  it('asks for no summary and shows no block of it', async () => {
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
    await waitFor(() => expect(screen.queryAllByText(/Načítám blok/)).toHaveLength(0));
    expect(api.requests('/api/analytics/me/summary')).toHaveLength(0);
    // An admin reads every course (no "Moje kurzy", PV-4): not asked, not shown.
    expect(api.requests('/api/courses')).toHaveLength(0);
    expect(screen.queryByRole('region', { name: i18n.t('dashboard:courses.title') })).toBeNull();
    expect(api.all().length).toBeGreaterThan(0);
    expect(screen.queryByRole('region', { name: i18n.t('dashboard:study.title') })).toBeNull();
  });
});
