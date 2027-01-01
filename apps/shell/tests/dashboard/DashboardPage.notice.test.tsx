// @vitest-environment jsdom
import { Suspense } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { fakeApi, json, page } from './fake-api';

// #1003, AN-070: an admin's overview has no "Moje studium", so the notice alone asks for its texts (`study`).
afterEach(cleanup);

const empty = () => json(page([]));
const api = fakeApi({
  '/api/chapters/reading-progress': empty,
  '/api/attempts/mine': () => json([]),
  '/api/quizzes': empty,
  '/api/results': empty,
  '/api/chapters': empty,
});

it('an admin is told what an admin sees, with its texts loaded for it and nothing asked about an objection', async () => {
  localStorage.setItem('mish.cookies-ack', '1');
  const i18n = await createI18n({ namespaces: ['shell'] });
  const setup = await freshAuth(tokensFor('admin-sub', ['student', 'admin'], 'Admin'));
  vi.stubGlobal('fetch', api.spy);
  const { default: Dashboard } = await import('../../src/dashboard/DashboardPage');
  await act(() => setup.client.restore());
  expect(i18n.hasResourceBundle('cs', 'study')).toBe(false);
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
  // The names are read on every try: the catalogue comes with the page.
  const notice = await waitFor(() => screen.getByRole('region', { name: i18n.t('study:notice.staff.title') }), {
    timeout: 10_000,
  });
  expect(within(notice).getByText(i18n.t('study:notice.staff.admin'))).toBeTruthy();
  expect(within(notice).queryByText(i18n.t('study:notice.staff.teacher'))).toBeNull();
  expect(within(notice).queryByRole('link', { name: i18n.t('study:notice.objectionLink') })).toBeNull();
  expect(api.requests('/api/analytics/me/data')).toHaveLength(0);
}, 30_000);
