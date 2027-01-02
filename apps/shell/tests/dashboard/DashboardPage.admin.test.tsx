// @vitest-environment jsdom
import { Suspense, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
let running: unknown[] = [];
let read: unknown[] = [];
let readingAnswer: (() => Response | Promise<Response>) | null = null;
const api = fakeApi({
  '/api/chapters/reading-progress': () => readingAnswer?.() ?? json(page(read)),
  '/api/attempts/mine': () => json(running),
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

const show = () =>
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

const loaded = async () => {
  show();
  await screen.findByRole('heading', { level: 1 });
  await screen.findByRole('region', { name: i18n.t('dashboard:results.title') });
  await waitFor(() => expect(screen.queryAllByText(/Načítám/)).toHaveLength(0));
};
const block = (key: string) => screen.queryByRole('region', { name: i18n.t(`dashboard:${key}.title`) });

describe('admin overview: no Moje studium (AN-6)', () => {
  it('asks for no summary and shows no block of it', async () => {
    show();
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

describe('admin overview: finding a person and the summary of use (#1061)', () => {
  it('links to the search', async () => {
    await loaded();
    expect(screen.getByRole('link', { name: i18n.t('dashboard:findPerson') }).getAttribute('href')).toBe('/people');
    expect(screen.getByRole('link', { name: i18n.t('dashboard:useSummary') }).getAttribute('href')).toBe(
      '/use-summary',
    );
  });
});

describe('admin overview: the student blocks only with something started', () => {
  afterEach(() => {
    running = [];
    read = [];
    readingAnswer = null;
  });

  it('nothing read and no attempt running: neither block', async () => {
    await loaded();
    expect(block('reading')).toBeNull();
    expect(block('todo')).toBeNull();
    expect(block('results')).not.toBeNull();
  });

  it('a chapter in progress and a running attempt: both, before the results', async () => {
    read = [
      {
        chapter: { id: 'c1', name: 'Kosti' },
        subchapterCount: 2,
        progress: { readSubchapterIds: ['a'], lastSubchapterId: 'a' },
      },
    ];
    running = [{ attemptId: 'a1', quizId: 'q1', quizName: 'Lebka', answeredCount: 1, questionCount: 6 }];
    await loaded();
    const results = block('results')!;
    for (const key of ['reading', 'todo'])
      expect(block(key)!.compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A phone shows three rows of a block; a running attempt always.
    expect(screen.getByText('Lebka').closest('li')!.hasAttribute('data-keep')).toBe(true);
  });

  it('a failed block stays while it is tried again and after it fails again', async () => {
    const failure = () => json({ code: 'INTERNAL_ERROR', status: 500 }, 500);
    readingAnswer = failure;
    await loaded();
    const retry = within(block('reading')!).getByRole('button', { name: i18n.t('dashboard:error.retry') });
    let answer = (_: Response) => {};
    readingAnswer = () => new Promise<Response>((resolve) => (answer = resolve));
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(api.requests('/api/chapters/reading-progress')).toHaveLength(2));
    expect(retry.isConnected).toBe(true);
    await act(async () => answer(failure()));
    expect(block('reading')).not.toBeNull();
    expect(retry.isConnected).toBe(true);
    expect(screen.getByText(i18n.t('dashboard:error.again'))).toBeTruthy();
    expect(document.activeElement).toBe(retry);
  });
});
