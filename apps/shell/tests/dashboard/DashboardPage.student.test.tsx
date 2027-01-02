// @vitest-environment jsdom
import { Suspense, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { onlineManager } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import {
  attempt,
  chapter,
  course,
  fakeApi,
  json,
  page,
  problem,
  quiz,
  reading,
  result,
  studySummary,
  type Handler,
} from './fake-api';

// NAV-005, R55: the student's overview (#63). One persona per file (@mish/auth is one module graph per page).
let i18n: I18n;
let Dashboard: ComponentType;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`dashboard:${key}`, values);

type Answers = Partial<
  Record<'progress' | 'attempts' | 'quizzes' | 'results' | 'chapters' | 'study' | 'courses' | 'other', Handler>
>;
let answers: Answers;
const empty = () => json(page([]));
const defaults = (): Answers => ({
  progress: empty,
  attempts: () => json([]),
  quizzes: empty,
  results: empty,
  chapters: empty,
  study: () => json(studySummary()),
  courses: empty,
});
const api = fakeApi({
  '/api/chapters/reading-progress': (u) => (answers.progress ?? empty)(u),
  '/api/attempts/mine': (u) => (answers.attempts ?? (() => json([])))(u),
  '/api/quizzes': (u) => (answers.quizzes ?? empty)(u),
  '/api/results': (u) => (answers.results ?? empty)(u),
  '/api/chapters': (u) => (answers.chapters ?? empty)(u),
  '/api/analytics/me/summary': (u) => (answers.study ?? (() => json(studySummary())))(u),
  '/api/results/overview': (u) => (answers.other ?? empty)(u),
  '/api/courses': (u) => (answers.courses ?? empty)(u),
  '/api/models/m-c1/pictures/p-c1': () => new Response('png', { headers: { 'Content-Type': 'image/png' } }),
});

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
  const setup = await freshAuth(tokensFor('bart-sub', ['student'], 'Bart'));
  vi.stubGlobal('fetch', api.spy);
  ({ default: Dashboard } = await import('../../src/dashboard/DashboardPage'));
  await act(() => setup.client.restore());
});
beforeEach(() => {
  answers = defaults();
});
afterEach(() => {
  cleanup();
  api.spy.mockClear();
});

function renderDashboard(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/dashboard']}>
          <Suspense fallback={null}>
            <Dashboard />
          </Suspense>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

const block = (title: string) => screen.getByRole('region', { name: t(title) });
const settled = async () => {
  await waitFor(() => expect(screen.queryAllByText(/Načítám blok/)).toHaveLength(0));
};

describe('student overview: blocks (NAV-005)', () => {
  it('#855: one h1 "Přehled" and the four blocks of the design', async () => {
    renderDashboard();
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('shell:nav.dashboard') })).toBeTruthy();
    for (const key of ['reading', 'todo', 'results', 'news']) expect(block(`${key}.title`)).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('#662, NAV-016: what to go on with first, the news last', async () => {
    renderDashboard();
    await settled();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      t('reading.title'),
      t('courses.title'),
      t('todo.title'),
      t('results.title'),
      i18n.t('dashboard:study.title'),
      t('news.title'),
    ]);
  });

  it('"Pokračovat ve čtení": chapter, "Přečteno 14 z 32", last visit and a link to the last subchapter', async () => {
    answers.progress = () => json(page([reading('c1', 'Kosti dolní končetiny'), reading('c2', 'Svaly')]));
    renderDashboard();
    const reading1 = block('reading.title');
    const link = await within(reading1).findByRole('link', { name: /Kosti dolní končetiny/ });
    expect(link.getAttribute('href')).toBe('/chapters/c1?subchapter=sub-3');
    expect(within(reading1).getAllByText(new RegExp(t('reading.progress', { read: 14, count: 32 })))).toHaveLength(2);
    const bar = within(reading1).getAllByRole('progressbar')[0]!;
    expect(bar.getAttribute('aria-valuenow')).toBe('44');
    expect(bar.getAttribute('aria-label')).toBe(t('reading.barLabel', { name: 'Kosti dolní končetiny' }));
    expect(within(reading1).getAllByRole('listitem')).toHaveLength(2);
    expect(api.requests('/api/chapters/reading-progress')[0]!.searchParams.get('size')).toBe('20');
  });

  it('#674: the picture of the model for the first chapter only, asked for once and said to nobody', async () => {
    URL.createObjectURL = () => 'blob:picture';
    URL.revokeObjectURL = () => undefined;
    const pictured = (id: string, name: string) => {
      const entry = reading(id, name);
      return { ...entry, chapter: { ...entry.chapter, mainModelId: `m-${id}`, mainModelPictureId: `p-${id}` } };
    };
    answers.progress = () => json(page([pictured('c1', 'Kosti'), pictured('c2', 'Svaly')]));
    renderDashboard();
    await within(block('reading.title')).findByRole('link', { name: /Kosti/ });
    const images = block('reading.title').querySelectorAll('img');
    expect([...images].map((image) => image.getAttribute('alt'))).toEqual(['']);
    await waitFor(() => expect(images[0]!.getAttribute('src')).toBe('blob:picture'));
    const asked = api.all().filter((url) => url.pathname.includes('/pictures/'));
    expect(asked.map((url) => url.pathname)).toEqual(['/api/models/m-c1/pictures/p-c1']);
  });

  it('#252: fully read chapters are not offered; at most three in progress; empty state when none is', async () => {
    const done = (id: string, name: string) =>
      reading(id, name, {
        subchapterCount: 2,
        progress: {
          chapterId: id,
          lastSubchapterId: 'sub-1',
          readSubchapterIds: ['sub-0', 'sub-1'],
          lastVisited: '2026-11-24T10:00:00Z',
        },
      });
    answers.progress = () =>
      json(
        page([
          done('d1', 'Hotová'),
          reading('c1', 'Rozečtená 1'),
          reading('c2', 'Rozečtená 2'),
          reading('c3', 'Rozečtená 3'),
          reading('c4', 'Rozečtená 4'),
        ]),
      );
    renderDashboard();
    const block1 = block('reading.title');
    await within(block1).findByRole('link', { name: /Rozečtená 1/ });
    expect(within(block1).queryByText(/Hotová/)).toBeNull();
    expect(within(block1).getAllByRole('listitem')).toHaveLength(3);
    cleanup();
    answers.progress = () => json(page([done('d1', 'Hotová')]));
    renderDashboard();
    expect(await within(block('reading.title')).findByText(t('reading.empty'))).toBeTruthy();
  });

  it('a chapter without a remembered subchapter opens at its start', async () => {
    answers.progress = () =>
      json(
        page([
          reading('c1', 'Kapitola', {
            progress: { chapterId: 'c1', lastSubchapterId: null, readSubchapterIds: [], lastVisited: null },
          }),
        ]),
      );
    renderDashboard();
    const link = await screen.findByRole('link', { name: /Kapitola/ });
    expect(link.getAttribute('href')).toBe('/chapters/c1');
  });

  it('#1058: a quiz to do says its date; one closed by it is not offered', async () => {
    const dueAt = '2027-01-15T22:59:00.000Z';
    answers.quizzes = () =>
      json(
        page([
          quiz('q1', 'Kosti stehna', { dueAt, pastDue: true, closeAfterDue: false }),
          quiz('q2', 'Svaly kyčle', { dueAt, pastDue: true, closeAfterDue: true }),
        ]),
      );
    renderDashboard();
    const todo = block('todo.title');
    await within(todo).findByRole('link', { name: /Kosti stehna/ });
    expect(within(todo).queryByText(/Svaly kyčle/)).toBeNull();
    expect(within(todo).getByRole('listitem').textContent).toContain(t('todo.pastDue', { date: '' }).trim());
  });

  it('#1058: a quiz to do whose date closes it says when it closes', async () => {
    const dueAt = '2027-01-15T22:59:00.000Z';
    answers.quizzes = () => json(page([quiz('q1', 'Kosti stehna', { dueAt, pastDue: false, closeAfterDue: true })]));
    renderDashboard();
    const todo = block('todo.title');
    await within(todo).findByRole('link', { name: /Kosti stehna/ });
    expect(within(todo).getByRole('listitem').textContent).toContain(t('todo.closes', { date: '' }).trim());
  });

  it('QZ-095: a quiz to write says her own limit', async () => {
    answers.quizzes = () =>
      json(
        page([
          quiz('q1', 'Kosti', { timeLimit: 15, ownTimeLimit: 30 }),
          quiz('q2', 'Svaly', { timeLimit: 15, ownTimeLimit: 0 }),
        ]),
      );
    renderDashboard();
    const todo = block('todo.title');
    await within(todo).findByRole('link', { name: /Kosti/ });
    const [first, second] = within(todo).getAllByRole('listitem');
    expect(first!.textContent).toContain(t('todo.metaOwnTime', { minutes: 30 }));
    expect(second!.textContent).toContain(t('todo.ownNoLimit'));
    expect(todo.textContent).not.toContain(t('todo.metaTime', { minutes: 15 }));
  });

  it('"Kvízy k vyplnění": running attempts first with the remaining time, then published quizzes without a result (max 5)', async () => {
    answers.attempts = () => json([attempt('a1', 'q2', 'Svaly kyčle')]);
    answers.quizzes = () =>
      json(
        page([
          quiz('q1', 'Kosti stehna', { chapterName: 'Kosti dolní končetiny', questionCount: 10, timeLimit: 15 }),
          quiz('q2', 'Svaly kyčle'),
          quiz('q3', 'Lebka'),
          ...[4, 5, 6, 7, 8].map((i) => quiz(`q${i}`, `Další ${i}`, { timeLimit: 0 })),
        ]),
      );
    answers.results = () => json(page([result('r3', 'q3', 'Lebka')]));
    renderDashboard();
    const todo = block('todo.title');
    await within(todo).findByRole('link', { name: /Svaly kyčle/ });
    const items = within(todo).getAllByRole('listitem');
    expect(items).toHaveLength(5);
    // The running one first: "Rozepsaný · 4 z 8 otázek", 12 minutes left, continues the attempt.
    // #662: said by a badge in words, not by colour alone.
    expect(within(items[0]!).getByText(t('todo.started'))).toBeTruthy();
    expect(within(items[1]!).queryByText(t('todo.started'))).toBeNull();
    expect(items[0]!.textContent).toContain(t('todo.running', { answered: 4, total: 8 }));
    expect(items[0]!.textContent).toContain(t('todo.remaining', { minutes: 12 }));
    expect(
      within(items[0]!)
        .getByRole('link', { name: /Svaly kyčle/ })
        .getAttribute('href'),
    ).toBe('/quizzes/q2/attempt');
    expect(within(items[0]!).getByText(t('todo.finish'))).toBeTruthy();
    // Then not yet taken quizzes: q1 (opens the detail), not q2 (running, listed once) and not q3 (has a result).
    expect(
      within(items[1]!)
        .getByRole('link', { name: /Kosti stehna/ })
        .getAttribute('href'),
    ).toBe('/quizzes/q1');
    expect(items[1]!.textContent).toContain(t('todo.chapter', { name: 'Kosti dolní končetiny' }));
    expect(within(todo).queryByText(/Lebka/)).toBeNull();
    expect(within(todo).getAllByText(/Svaly kyčle/)).toHaveLength(1);
    expect(
      within(todo)
        .getByRole('link', { name: t('todo.all', { count: 8 }) })
        .getAttribute('href'),
    ).toBe('/quizzes');
    // The listing is the newest published quizzes (the page needs 20 to subtract the done ones).
    const q = api.requests('/api/quizzes')[0]!.searchParams;
    expect([q.get('state'), q.get('sortBy'), q.get('sortDir'), q.get('size')]).toEqual([
      'published',
      'updated',
      'desc',
      '20',
    ]);
  });

  it('NAV-010: every quiz of the loaded page done but the listing has more → no "hotovo", a link "Zobrazit všechny (N)" instead', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => quiz(`q${i}`, `Kvíz ${i}`));
    answers.quizzes = () => json(page(twenty, 25));
    answers.results = () => json(page(twenty.map((q, i) => result(`r${i}`, q.id, q.name))));
    renderDashboard();
    const todo = block('todo.title');
    const all = await within(todo).findByRole('link', { name: t('todo.all', { count: 25 }) });
    expect(all.getAttribute('href')).toBe('/quizzes');
    expect(within(todo).getByText(t('todo.more', { count: 20 }))).toBeTruthy();
    expect(within(todo).queryByText(t('todo.empty'))).toBeNull();
    expect(within(todo).queryAllByRole('listitem')).toHaveLength(0);
  });

  it('NAV-010: "hotovo" only when the listing is complete (total = the loaded page) and everything in it is done', async () => {
    const two = [quiz('q1', 'Kvíz 1'), quiz('q2', 'Kvíz 2')];
    answers.quizzes = () => json(page(two, 2));
    answers.results = () => json(page(two.map((q, i) => result(`r${i}`, q.id, q.name))));
    renderDashboard();
    const todo = block('todo.title');
    expect(await within(todo).findByText(t('todo.empty'))).toBeTruthy();
    expect(within(todo).queryByText(t('todo.more', { count: 2 }))).toBeNull();
  });

  it('"Poslední výsledky": the latest result of each quiz, 5 newest, with the percentage and a link to the result', async () => {
    answers.results = () =>
      json(
        page([
          result('r1', 'q1', 'Kosti pánve', { percentage: 79.6, passPercent: 80, created: '2026-11-12T10:00:00Z' }),
          result('r2', 'q2', 'Lebka', { percentage: 60, created: '2026-11-03T10:00:00Z' }),
          ...[3, 4, 5, 6, 7].map((i) => result(`r${i}`, `q${i}`, `Starší ${i}`, { created: '2026-10-01T10:00:00Z' })),
        ]),
      );
    renderDashboard();
    const results = block('results.title');
    const first = await within(results).findByRole('link', { name: /Kosti pánve/ });
    expect(first.getAttribute('href')).toBe('/quizzes/results/r1');
    expect(within(results).getAllByRole('listitem')).toHaveLength(5);
    expect(first.closest('li')!.textContent).toMatch(/79\s?%/);
    expect(within(results).getAllByText(/Starší/)).toHaveLength(3);
    expect(
      within(results)
        .getByRole('link', { name: t('results.all') })
        .getAttribute('href'),
    ).toBe('/quizzes/results');
    const q = api.requests('/api/results')[0]!.searchParams;
    expect([q.get('latestPerQuiz'), q.get('sortBy'), q.get('sortDir'), q.get('size')]).toEqual([
      'true',
      'created',
      'desc',
      '100',
    ]);
  });

  it('"Nově publikováno": chapters and quizzes together, newest change first, 5 of them', async () => {
    answers.chapters = () =>
      json(
        page([
          chapter('c1', 'Kloub kolenní', { updated: '2026-11-25T10:00:00Z' }),
          chapter('c2', 'Starší kapitola', { updated: '2026-10-01T10:00:00Z' }),
        ]),
      );
    answers.quizzes = () =>
      json(
        page([
          quiz('q1', 'Nejnovější kvíz', { updated: '2026-11-26T10:00:00Z' }),
          quiz('q2', 'Prostřední kvíz', { updated: '2026-11-20T10:00:00Z' }),
          quiz('q3', 'Kvíz A', { updated: '2026-11-10T10:00:00Z' }),
          quiz('q4', 'Kvíz B', { updated: '2026-11-09T10:00:00Z' }),
        ]),
      );
    renderDashboard();
    const news = block('news.title');
    await within(news).findByRole('link', { name: /Kloub kolenní/ });
    const items = within(news).getAllByRole('listitem');
    expect(items).toHaveLength(5);
    expect(items[0]!.textContent).toContain(t('news.quiz', { name: 'Nejnovější kvíz' }));
    expect(items[1]!.textContent).toContain(t('news.chapter', { name: 'Kloub kolenní' }));
    expect(
      within(items[1]!)
        .getByRole('link', { name: /Kloub kolenní/ })
        .getAttribute('href'),
    ).toBe('/chapters/c1');
    expect(within(news).queryByText(/Starší kapitola/)).toBeNull();
    const q = api.requests('/api/chapters')[0]!.searchParams;
    expect([q.get('state'), q.get('sortBy'), q.get('sortDir'), q.get('size')]).toEqual([
      'published',
      'updated',
      'desc',
      '5',
    ]);
  });
});

describe('student overview: a running attempt’s time (#662)', () => {
  const running = (remainingSeconds: number) => () => json([attempt('a1', 'q2', 'Svaly', { remainingSeconds })]);
  const row = () => within(block('todo.title')).getByRole('listitem').textContent!;

  it('at zero it says that the time is over, not that a minute is left', async () => {
    answers.attempts = running(0);
    renderDashboard();
    await within(block('todo.title')).findByRole('listitem');
    expect(row()).toContain(t('todo.timeUp'));
    expect(row()).not.toContain(t('todo.remaining', { minutes: 1 }));
  });

  it('counts down at each minute of the time left, without asking again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      answers.attempts = running(90);
      renderDashboard();
      await within(block('todo.title')).findByRole('listitem');
      expect(row()).toContain(t('todo.remaining', { minutes: 2 }));
      // 90 s left: "1 minuta" from 60 s on, half a minute later, not a minute after the page was opened.
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(row()).toContain(t('todo.remaining', { minutes: 1 }));
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(row()).toContain(t('todo.timeUp'));
      expect(api.requests('/api/attempts/mine')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is right as soon as a slept page is shown again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      answers.attempts = running(600);
      renderDashboard();
      await within(block('todo.title')).findByRole('listitem');
      // Asleep: the clock went on, the timers did not.
      vi.setSystemTime(Date.now() + 660_000);
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      expect(row()).toContain(t('todo.timeUp'));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('student overview: retry and offline (#662)', () => {
  it('a pending retry keeps the keyboard on its busy button; a failed one says so, a good one goes to the heading', async () => {
    answers.results = () => problem(500);
    renderDashboard();
    const results = block('results.title');
    const retry = await within(results).findByRole('button', { name: t('error.retry') });
    let answer: (response: Response) => void = () => undefined;
    answers.results = () => new Promise<Response>((resolve) => (answer = resolve));
    // WebKit: a clicked button is not focused, the focus is on <main> or nowhere.
    fireEvent.click(retry);
    await waitFor(() => expect(retry.getAttribute('aria-disabled')).toBe('true'));
    expect(document.activeElement).toBe(retry);
    // Seen, not only said: the design system's busy button.
    expect(within(retry).getByRole('progressbar', { name: t('loading', { title: t('results.title') }) })).toBeTruthy();
    await act(async () => answer(problem(500)));
    await waitFor(() => expect(retry.getAttribute('aria-disabled')).not.toBe('true'));
    expect(within(results).getByRole('alert').textContent).toContain(t('error.again'));
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(retry.getAttribute('aria-disabled')).toBe('true'));
    await act(async () => answer(json(page([result('r1', 'q1', 'Kosti pánve')]))));
    await within(results).findByRole('link', { name: /Kosti pánve/ });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(results).getByRole('heading', { name: t('results.title') })),
    );
  });

  it('"it failed again" is about the last retry only: gone once the block has had its data', async () => {
    answers.results = () => problem(500);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderDashboard(client);
    const results = block('results.title');
    fireEvent.click(await within(results).findByRole('button', { name: t('error.retry') }));
    await within(results).findByText(t('error.again'));
    answers.results = () => json(page([result('r1', 'q1', 'Kosti pánve')]));
    fireEvent.click(within(results).getByRole('button', { name: t('error.retry') }));
    await within(results).findByRole('link', { name: /Kosti pánve/ });
    // A later request of its own fails, and nothing is cached any more.
    answers.results = () => problem(500);
    await act(() => client.resetQueries());
    await within(results).findByRole('alert');
    expect(within(results).queryByText(t('error.again'))).toBeNull();
  });

  it('when everything fails, no block claims that the others work', async () => {
    for (const key of ['progress', 'attempts', 'quizzes', 'results', 'chapters', 'study', 'courses'] as const)
      answers[key] = () => problem(500);
    renderDashboard();
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(6));
    for (const alert of screen.getAllByRole('alert'))
      expect(alert.textContent).toBe(
        t('error.title', { title: within(alert.closest('section')!).getByRole('heading').textContent }) +
          t('error.retry'),
      );
  });

  it('the region that says "offline" is there before the text, so that the text is announced', async () => {
    const view = renderDashboard();
    await settled();
    const regions = () => [...view.container.querySelectorAll('p[role="status"]')];
    expect(regions().map((p) => p.textContent)).toEqual(['']);
  });

  it('offline with nothing cached says so, and loads when the connection is back', async () => {
    onlineManager.setOnline(false);
    try {
      renderDashboard();
      const said = await screen.findByText(`${t('offline.title')}. ${t('offline.text')}`);
      expect(said.getAttribute('role')).toBe('status');
      expect(screen.getByText(t('offline.title'))).toBeTruthy();
      expect(api.all()).toHaveLength(0);
    } finally {
      act(() => onlineManager.setOnline(true));
    }
    await settled();
    expect(screen.queryByText(t('offline.title'))).toBeNull();
  });
});

describe('student overview: empty states, loading, errors, calls (NAV-005, R55)', () => {
  it('every block has its own empty state when there is nothing', async () => {
    renderDashboard();
    await settled();
    for (const key of ['reading', 'todo', 'results', 'news'])
      expect(within(block(`${key}.title`)).getByText(t(`${key}.empty`))).toBeTruthy();
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
  });

  it('each block shows its own skeleton while its data is on the way', async () => {
    const gate: { open: () => void } = { open: () => undefined };
    const wait = new Promise<void>((resolve) => (gate.open = resolve));
    answers.progress = async () => {
      await wait;
      return json(page([reading('c1', 'Pozdní kapitola')]));
    };
    renderDashboard();
    // The other blocks are done at once; only "Pokračovat ve čtení" is still loading.
    await within(block('todo.title')).findByText(t('todo.empty'));
    expect(within(block('reading.title')).getByText(t('loading', { title: t('reading.title') }))).toBeTruthy();
    expect(within(block('reading.title')).queryByText(t('reading.empty'))).toBeNull();
    gate.open();
    expect(await within(block('reading.title')).findByRole('link', { name: /Pozdní kapitola/ })).toBeTruthy();
  });

  it('#662: the blocks wait unseen until all above another one have answered, a slow one for a while only', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      answers.progress = () => new Promise<Response>(() => undefined);
      renderDashboard();
      await within(block('todo.title')).findByText(t('todo.empty'));
      expect(screen.getByText(t('loadingAll'))).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.queryByText(t('loadingAll'))).toBeNull();
      expect(within(block('reading.title')).getByText(t('loading', { title: t('reading.title') }))).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failing block shows its own error with a retry; the other blocks and the page stay', async () => {
    answers.results = () => problem(500);
    answers.chapters = () => json(page([chapter('c1', 'Kloub kolenní')]));
    renderDashboard();
    const results = block('results.title');
    const alert = await within(results).findByRole('alert');
    expect(alert.textContent).toContain(t('error.title', { title: t('results.title') }));
    expect(within(block('news.title')).getByRole('link', { name: /Kloub kolenní/ })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: i18n.t('shell:nav.dashboard') })).toBeTruthy();
    // Retry asks again and the block recovers.
    answers.results = () => json(page([result('r1', 'q1', 'Kosti pánve')]));
    fireEvent.click(within(results).getByRole('button', { name: t('error.retry') }));
    expect(await within(results).findByRole('link', { name: /Kosti pánve/ })).toBeTruthy();
  });

  it('the to-do block fails as a whole when a list it needs fails (it would show done quizzes as open)', async () => {
    answers.quizzes = () => json(page([quiz('q1', 'Kosti stehna')]));
    answers.results = () => problem(500);
    renderDashboard();
    const todo = block('todo.title');
    expect((await within(todo).findByRole('alert')).textContent).toContain(
      t('error.title', { title: t('todo.title') }),
    );
    expect(within(todo).queryByText(/Kosti stehna/)).toBeNull();
  });

  it('R55: seven calls (five listings, "Moje studium", "Moje kurzy"), all reads of what a student may read; none of the teacher’s', async () => {
    renderDashboard();
    await settled();
    const paths = api
      .all()
      .map((u) => u.pathname)
      .sort();
    expect(paths).toEqual(
      [
        '/api/analytics/me/summary',
        '/api/attempts/mine',
        '/api/chapters',
        '/api/chapters/reading-progress',
        '/api/courses',
        '/api/quizzes',
        '/api/results',
      ].sort(),
    );
    expect(api.all().length).toBeLessThanOrEqual(8);
    for (const u of api.all()) {
      expect(u.searchParams.has('ownerId')).toBe(false);
      expect(u.searchParams.has('hasIssues')).toBe(false);
      expect(u.searchParams.get('state')).not.toBe('draft');
      expect(u.searchParams.has('mine')).toBe(false);
    }
    expect(api.requests('/api/attempts/mine')[0]!.searchParams.get('state')).toBe('in-progress');
    // AN-030: no operation takes a user id: the summary is asked without any parameter
    expect([...api.requests('/api/analytics/me/summary')[0]!.searchParams.keys()]).toEqual([]);
  });
});

// PV-4, CRS-030: "Moje kurzy" – published courses with a chapter the student may read, asked as `visible=true`.
describe('student overview: Moje kurzy (PV-4, CRS-030)', () => {
  it('the first five visible courses with their chapters and a link, and all of them counted', async () => {
    answers.courses = () =>
      json(
        page(
          [1, 2, 3, 4, 5].map((i) => course(`k${i}`, `Kurz ${i}`)),
          7,
        ),
      );
    renderDashboard();
    const courses = block('courses.title');
    const link = await within(courses).findByRole('link', {
      name: t('linkLabel', { action: t('courses.open'), name: 'Kurz 1' }),
    });
    expect(link.getAttribute('href')).toBe('/courses/k1');
    expect(within(courses).getAllByRole('listitem')).toHaveLength(5);
    expect(within(courses).getAllByText(t('courses.chapters', { count: 2 }))).toHaveLength(5);
    expect(within(courses).queryByText(t('courses.published'))).toBeNull();
    expect(
      within(courses)
        .getByRole('link', { name: t('courses.all', { count: 7 }) })
        .getAttribute('href'),
    ).toBe('/courses');
    const asked = api.requests('/api/courses')[0]!;
    expect(asked.searchParams.get('visible')).toBe('true');
    expect(asked.searchParams.get('size')).toBe('5');
  });

  it('#1057: a student with no course yet is told about joining with a code', async () => {
    renderDashboard();
    const courses = block('courses.title');
    expect(await within(courses).findByText(t('courses.emptyJoin'))).toBeTruthy();
    expect(
      within(courses)
        .getByRole('link', { name: t('courses.join') })
        .getAttribute('href'),
    ).toBe('/courses/join');
  });

  it('no course yet: an empty state; a failure is its own error with a retry', async () => {
    renderDashboard();
    expect(await within(block('courses.title')).findByText(t('courses.empty'))).toBeTruthy();
    cleanup();
    answers.courses = () => problem(500);
    renderDashboard();
    const failed = await within(block('courses.title')).findByRole('alert');
    expect(failed.textContent).toContain(t('error.title', { title: t('courses.title') }));
    answers.courses = () => json(page([course('k1', 'Mozek')]));
    fireEvent.click(within(block('courses.title')).getByRole('button', { name: t('error.retry') }));
    expect(await within(block('courses.title')).findByText('Mozek')).toBeTruthy();
  });
});

// AN-6: the block "Moje studium" of the overview (the short form of the profile's section).
describe('student overview: Moje studium (AN-6)', () => {
  const ts = (key: string, values: Record<string, unknown> = {}) => i18n.t(`study:${key}`, values);
  const study = () => screen.getByRole('region', { name: t('study.title') });

  it('shows the two counts, at most three tips with links, and a link to the whole of it in the profile', async () => {
    answers.study = () =>
      json(
        studySummary({
          chapters: { inProgress: 2, completed: 1 },
          recommendations: [
            { kind: 'chapter', quizId: 'q1', chapterId: 'c1', chapterName: 'Mozek' },
            { kind: 'chapter', quizId: 'q2', chapterId: 'c2', chapterName: 'Srdce' },
            { kind: 'model-area', quizId: 'q2', area: { modelId: 'm1', modelName: 'Model srdce', areaName: 'Síň' } },
            { kind: 'chapter', quizId: 'q3', chapterId: 'c3', chapterName: 'Plíce' },
          ],
          quizAverages: [{ quizId: 'q1', quizName: 'Kvíz', own: 40, cohort: null }],
        }),
      );
    renderDashboard();
    const block1 = study();
    await within(block1).findByText(ts('compact.counts', { inProgress: 2, completed: 1 }));
    expect(within(block1).getAllByRole('listitem')).toHaveLength(3);
    expect(within(block1).getByRole('link', { name: /Mozek/ }).getAttribute('href')).toBe('/chapters/c1');
    expect(
      within(block1)
        .getByRole('link', { name: /Model srdce/ })
        .getAttribute('href'),
    ).toBe('/models/m1?area=S%C3%AD%C5%88');
    expect(within(block1).queryByText(/Plíce/)).toBeNull();
    expect(
      within(block1)
        .getByRole('link', { name: ts('compact.more') })
        .getAttribute('href'),
    ).toBe('/profile');
  });

  it('nothing read and nothing finished: an encouraging empty state with a way to start, no error', async () => {
    renderDashboard();
    const block1 = study();
    expect(await within(block1).findByText(ts('compact.empty'))).toBeTruthy();
    expect(within(block1).getByRole('link', { name: ts('reading.emptyAction') })).toBeTruthy();
    expect(within(block1).queryByRole('alert')).toBeNull();
  });

  it('R55: it fails on its own, with a retry, and the other blocks keep working', async () => {
    answers.study = () => problem(500);
    answers.results = () => json(page([result('r1', 'q1', 'Kosti stehna')]));
    renderDashboard();
    const failed = await within(study()).findByRole('alert');
    expect(failed.textContent).toContain(t('error.title', { title: t('study.title') }));
    expect(await within(block('results.title')).findByText(/Kosti stehna/)).toBeTruthy();
    answers.study = () => json(studySummary({ chapters: { inProgress: 1, completed: 0 } }));
    fireEvent.click(within(failed.parentElement!).getByRole('button', { name: t('error.retry') }));
    expect(await within(study()).findByText(ts('compact.counts', { inProgress: 1, completed: 0 }))).toBeTruthy();
  });
});

describe('#441 a successful "Zkusit znovu" keeps the keyboard in the block', () => {
  it('a retry pressed from the keyboard moves the focus to the heading of the block, not to the page', async () => {
    answers.results = () => problem(500);
    renderDashboard();
    const results = block('results.title');
    await within(results).findByRole('alert');
    answers.results = () => json(page([result('r1', 'q1', 'Kosti pánve')]));
    const retry = within(results).getByRole('button', { name: t('error.retry') });
    // Enter on a focused button: the browser's click with the focus on it.
    retry.focus();
    fireEvent.click(retry);
    expect(await within(results).findByRole('link', { name: /Kosti pánve/ })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(within(results).getByRole('heading', { level: 2, name: t('results.title') }));
  });

  it('a reader who has moved on while the retry is on its way keeps the focus where it is', async () => {
    answers.results = () => problem(500);
    renderDashboard();
    const results = block('results.title');
    await within(results).findByRole('alert');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    answers.results = async () => {
      await gate;
      return json(page([result('r1', 'q1', 'Kosti pánve')]));
    };
    fireEvent.click(within(results).getByRole('button', { name: t('error.retry') }));
    const elsewhere = within(block('news.title')).getByRole('heading');
    elsewhere.focus();
    release();
    expect(await within(results).findByRole('link', { name: /Kosti pánve/ })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(elsewhere);
  });

  it("a retry that fails again (one of the block's lists still fails) does not take the focus when the block recovers later by itself", async () => {
    answers.quizzes = () => problem(500);
    answers.results = () => problem(500);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderDashboard(queryClient);
    const todo = block('todo.title');
    await within(todo).findByRole('alert');
    // The retry brings the quizzes but not the results: the block still fails.
    answers.quizzes = () => json(page([quiz('q1', 'Kosti stehna')]));
    const retry = within(todo).getByRole('button', { name: t('error.retry') });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(api.all().filter((u) => u.pathname === '/api/quizzes')).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(within(todo).getByRole('alert')).toBeTruthy();
    // The user clicks a blank spot of the page; later the lists are read again by themselves.
    retry.blur();
    answers.results = () => json(page([]));
    await act(() => queryClient.invalidateQueries());
    expect(await within(todo).findByRole('link', { name: /Kosti stehna/ })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(document.body);
  });

  it('the heading gets the keyboard once the retried data are shown', async () => {
    answers.results = () => problem(500);
    renderDashboard();
    const results = block('results.title');
    await within(results).findByRole('alert');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    answers.results = async () => {
      await gate;
      return json(page([result('r1', 'q1', 'Kosti pánve')]));
    };
    const retry = within(results).getByRole('button', { name: t('error.retry') });
    retry.focus();
    fireEvent.click(retry);
    expect(
      await within(results).findByRole('progressbar', { name: t('loading', { title: t('results.title') }) }),
    ).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const heading = within(results).getByRole('heading', { level: 2, name: t('results.title') });
    expect(document.activeElement).not.toBe(heading);
    release();
    expect(await within(results).findByRole('link', { name: /Kosti pánve/ })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('a retry that fails again after its skeleton does not focus the heading; the keyboard goes to the new "Zkusit znovu"', async () => {
    answers.results = () => problem(500);
    renderDashboard();
    const results = block('results.title');
    await within(results).findByRole('alert');
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    answers.results = async () => {
      await gate;
      return problem(500);
    };
    const retry = within(results).getByRole('button', { name: t('error.retry') });
    retry.focus();
    fireEvent.click(retry);
    expect(
      await within(results).findByRole('progressbar', { name: t('loading', { title: t('results.title') }) }),
    ).toBeTruthy();
    release();
    const again = await within(results).findByRole('button', { name: t('error.retry') });
    await waitFor(() => expect(document.activeElement).toBe(again));
    expect(document.activeElement).not.toBe(
      within(results).getByRole('heading', { level: 2, name: t('results.title') }),
    );
  });
});
