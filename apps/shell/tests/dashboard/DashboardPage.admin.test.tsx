// @vitest-environment jsdom
import { Suspense, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { chapter, fakeApi, json, page, quiz, studySummary } from './fake-api';

// AN-6, AN-012: an admin (not a teacher) gets the student's overview but has no learning records, so "Moje studium" is
// neither shown nor asked for (five calls, as before). One persona per file (@mish/auth is one module graph per page).
let i18n: I18n;
let Dashboard: ComponentType;
const empty = () => json(page([]));
let running: unknown[] = [];
let read: unknown[] = [];
let readingAnswer: (() => Response | Promise<Response>) | null = null;
let broken = false;
let chapterIssues: (() => Response | Promise<Response>) | null = null;
const quizzes = [quiz('q9', 'Nevyplněný')];
const api = fakeApi({
  '/api/chapters/reading-progress': () => readingAnswer?.() ?? json(page(read)),
  '/api/attempts/mine': () => json(running),
  '/api/quizzes': (url) =>
    url.searchParams.has('hasIssues')
      ? json(page(broken ? [quiz('q1', 'Cizí kvíz', { issueCount: 2, ownerName: 'Dana D.' })] : []))
      : json(page(quizzes)),
  '/api/results': empty,
  '/api/chapters': (url) =>
    url.searchParams.has('hasIssues')
      ? chapterIssues
        ? chapterIssues()
        : json(page(broken ? [chapter('c9', 'Cizí kapitola', { issueCount: 1, ownerId: 'x', ownerName: null })] : []))
      : empty(),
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
  await screen.findByRole('region', { name: i18n.t('dashboard:news.title') });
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

describe('admin overview: their own tasks and what needs repair (NAV-033)', () => {
  afterEach(() => {
    broken = false;
    chapterIssues = null;
    running = [];
    read = [];
  });

  const started = () => {
    read = [
      {
        chapter: { id: 'c1', name: 'Kosti' },
        subchapterCount: 2,
        progress: { readSubchapterIds: ['a'], lastSubchapterId: 'a' },
      },
    ];
    running = [{ attemptId: 'a1', quizId: 'q1', quizName: 'Lebka', answeredCount: 1, questionCount: 6 }];
  };
  const follows = (a: string, b: string) =>
    expect(block(a)!.compareDocumentPosition(block(b)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  it('a problem stands before reading and quizzes; nothing to repair after them', async () => {
    started();
    broken = true;
    await loaded();
    follows('attention', 'reading');
    follows('attention', 'todo');
    cleanup();
    broken = false;
    await loaded();
    follows('reading', 'attention');
    follows('todo', 'attention');
    follows('attention', 'news');
  });

  it('an answer that comes after the blocks are shown moves none of those above it', async () => {
    started();
    broken = true;
    let answer = (_: Response) => {};
    chapterIssues = () => new Promise<Response>((resolve) => (answer = resolve));
    show();
    await screen.findByText(i18n.t('dashboard:loadingAll'));
    await waitFor(() => expect(screen.queryByText(i18n.t('dashboard:loadingAll'))).toBeNull(), { timeout: 3000 });
    await act(async () => answer(json(page([]))));
    await screen.findByText(/Vlastník: Dana D\./);
    follows('reading', 'attention');
    follows('todo', 'attention');
  });

  it('a failed request is a failure, never "nothing to repair"', async () => {
    chapterIssues = () => json({ code: 'INTERNAL_ERROR', status: 500 }, 500);
    await loaded();
    const attention = within(block('attention')!);
    expect(attention.getByRole('button', { name: i18n.t('dashboard:error.retry') })).toBeTruthy();
    expect(attention.queryByText(i18n.t('dashboard:attention.emptyAll'))).toBeNull();
  });

  it('the tasks come first, every one shown on a phone too, with the ways into the content', async () => {
    await loaded();
    const tasks = block('admin')!;
    const hrefs = within(tasks)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      '/people',
      '/help/teacher-leaving',
      '/use-summary',
      '/courses/groups',
      '/models',
      '/chapters',
      '/quizzes',
      '/courses',
    ]);
    for (const row of within(tasks).getAllByRole('listitem')) expect(row.hasAttribute('data-keep')).toBe(true);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole('region')[0]).toBe(tasks);
  });

  it('shows nothing of a student that is not theirs: no results, no quizzes to take; results are not asked', async () => {
    await loaded();
    expect(block('results')).toBeNull();
    expect(api.requests('/api/results')).toHaveLength(0);
    expect(screen.queryByText('Nevyplněný', { exact: false })).not.toBeNull(); // the news keep it
    expect(block('todo')).toBeNull();
  });

  it('nothing to repair: one sentence', async () => {
    await loaded();
    expect(within(block('attention')!).getByText(i18n.t('dashboard:attention.emptyAll'))).toBeTruthy();
  });

  it("everyone's broken content, each with its owner", async () => {
    broken = true;
    await loaded();
    const attention = within(block('attention')!);
    expect(attention.getByText(/Vlastník: Dana D\./)).toBeTruthy();
    expect(attention.getByText(new RegExp(i18n.t('dashboard:news.unknownOwner')))).toBeTruthy();
    expect(attention.getAllByRole('listitem')).toHaveLength(2);
    expect(attention.getByRole('link', { name: /Cizí kvíz/ }).getAttribute('href')).toBe('/quizzes/q1/edit');
    // The list remembers "mine": the link says everybody's.
    const all = attention.getAllByRole('link', { name: /Zobrazit všechny/ }).map((a) => a.getAttribute('href'));
    expect(all).toEqual(['/quizzes?issues=1&scope=all', '/chapters?issues=1&scope=all']);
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
    expect(block('news')).not.toBeNull();
  });

  it('a chapter in progress and a running attempt: both, before the news, without quizzes to take', async () => {
    read = [
      {
        chapter: { id: 'c1', name: 'Kosti' },
        subchapterCount: 2,
        progress: { readSubchapterIds: ['a'], lastSubchapterId: 'a' },
      },
    ];
    running = [{ attemptId: 'a1', quizId: 'q1', quizName: 'Lebka', answeredCount: 1, questionCount: 6 }];
    await loaded();
    const news = block('news')!;
    for (const key of ['reading', 'todo'])
      expect(block(key)!.compareDocumentPosition(news) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(block('todo')!).getAllByRole('listitem')).toHaveLength(1);
    expect(within(block('todo')!).queryByRole('link', { name: /Zobrazit všechny/ })).toBeNull();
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
    expect(await screen.findByText(i18n.t('dashboard:error.again'))).toBeTruthy();
    expect(document.activeElement).toBe(retry);
  });
});
