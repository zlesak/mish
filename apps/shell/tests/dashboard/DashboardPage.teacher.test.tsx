// @vitest-environment jsdom
import { Suspense, type ComponentType } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { onlineManager } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { chapter, course, fakeApi, json, overview, page, problem, quiz, result, type Handler } from './fake-api';

// NAV-005, QZ-047, R55: the teacher's overview (#63). Persona alice (teacher), `sub` alice-sub.
let i18n: I18n;
let Dashboard: ComponentType;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`dashboard:${key}`, values);

let chapters: Handler;
let quizzes: Handler;
let results: Handler;
let overviews: Handler;
let courses: Handler;
const empty = () => json(page([]));
const isDraft = (u: URL) => u.searchParams.get('state') === 'draft';
const isIssues = (u: URL) => u.searchParams.get('hasIssues') === 'true';
const api = fakeApi({
  '/api/chapters': (u) => chapters(u),
  '/api/quizzes': (u) => quizzes(u),
  '/api/results': (u) => results(u),
  '/api/results/overview': (u) => overviews(u),
  '/api/courses': (u) => courses(u),
});
// The stack's courses: alice's own and dana's (a teacher sees every course, Q10 A); `mine=true` narrows to alice's.
const allCourses = [
  course('k1', 'Mozek', { ownerIds: ['alice-sub', 'dana-sub'], state: 'draft' }),
  course('k2', 'Srdce (Dana)', { ownerIds: ['dana-sub'] }),
  course('k3', 'Kosti', { chapterIds: ['c1'] }),
];
const coursesOf = (u: URL) =>
  json(
    page(
      u.searchParams.get('mine') === 'true' ? allCourses.filter((c) => c.ownerIds.includes('alice-sub')) : allCourses,
    ),
  );

beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
  const setup = await freshAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice'));
  vi.stubGlobal('fetch', api.spy);
  ({ default: Dashboard } = await import('../../src/dashboard/DashboardPage'));
  await act(() => setup.client.restore());
});
beforeEach(() => {
  // The notice about the data on learning (AN-070) comes before the offer of the tour: put away here.
  localStorage.setItem('mish.data-notice.alice-sub', '1');
  localStorage.setItem('mish.cookies-ack', '1');
  chapters = empty;
  quizzes = empty;
  results = empty;
  overviews = (u) => json(overview(u.searchParams.get('quizId')!));
  courses = empty;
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
/** "Vyžaduje pozornost" once it has answered: its element is the one in the place the answer chose. */
const answeredAttention = async () => {
  await settled();
  return block('attention.title');
};
const order = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
const titles = (...keys: string[]) => keys.map((key) => t(`${key}.title`));
const oneFinding = (u: URL) =>
  isIssues(u) ? json(page([quiz('q7', 'Kosti pánve', { issueCount: 1 })])) : json(page([]));
/** An answer held back until the test lets it go. */
function held(answer: Handler) {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => (open = resolve));
  const handler: Handler = async (u) => {
    await wait;
    return answer(u);
  };
  return { handler, open: () => open() };
}

describe('teacher overview: blocks (NAV-005)', () => {
  it('#855: the h1 is only "Přehled", with no actions or lead, over the teacher’s blocks, not the student’s', async () => {
    renderDashboard();
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('shell:nav.dashboard') })).toBeTruthy();
    expect(screen.queryByRole('group')).toBeNull();
    expect(document.title).toBe(`${i18n.t('shell:app.name')} – ${i18n.t('shell:nav.dashboard')}`);
    for (const key of ['drafts', 'submitted', 'attention', 'courses']) expect(block(`${key}.title`)).toBeTruthy();
    for (const key of ['reading', 'todo', 'results', 'news'])
      expect(screen.queryByRole('region', { name: t(`${key}.title`) })).toBeNull();
  });

  it.each([false, true])(
    'AN-070: the notice about the data stands under the h1 (phone: %s)',
    async (phone) => {
      localStorage.removeItem('mish.data-notice.alice-sub');
      vi.stubGlobal('matchMedia', () => ({
        matches: phone,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      onTestFinished(() => void vi.stubGlobal('matchMedia', undefined));
      renderDashboard();
      // The name is read on every try: the catalogue of `study` comes with the page (no "Moje studium" here).
      const notice = await waitFor(() => screen.getByRole('region', { name: i18n.t('study:notice.staff.title') }), {
        timeout: 5000,
      });
      expect(api.requests('/api/analytics/me/data')).toHaveLength(0);
      const h1 = screen.getByRole('heading', { level: 1 });
      expect(h1.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    },
    30_000,
  );

  it('#474: the tour offer opens the page, before the h1 (at 320 px the cookie bar covers the rest)', async () => {
    renderDashboard();
    const h1 = await screen.findByRole('heading', { level: 1 });
    const offer = screen.getByRole('region', { name: i18n.t('tour:offer.title') });
    expect(offer.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('main').firstElementChild).toBe(offer);
  });

  it('on a phone the offer is under the h1', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(width < 48rem)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    renderDashboard();
    const h1 = await screen.findByRole('heading', { level: 1 });
    const offer = screen.getByRole('region', { name: i18n.t('tour:offer.title') });
    expect(h1.compareDocumentPosition(offer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    vi.unstubAllGlobals();
    vi.stubGlobal('fetch', api.spy);
  });

  it('"Moje koncepty": own drafts of chapters and quizzes, asked with the caller’s own id (never someone else’s drafts)', async () => {
    chapters = (u) => (isDraft(u) ? json(page([chapter('c1', 'Svaly stehna', { state: 'draft' })])) : json(page([])));
    quizzes = (u) =>
      isDraft(u)
        ? json(page([quiz('q1', 'Kloub kolenní', { state: 'draft', updated: '2026-11-30T10:00:00Z' })]))
        : json(page([]));
    renderDashboard();
    const drafts = block('drafts.title');
    const chapterLink = await within(drafts).findByRole('link', { name: /Svaly stehna/ });
    expect(chapterLink.getAttribute('href')).toBe('/chapters/c1/edit');
    expect(
      within(drafts)
        .getByRole('link', { name: /Kloub kolenní/ })
        .getAttribute('href'),
    ).toBe('/quizzes/q1/edit');
    expect(within(drafts).getAllByText(t('drafts.badge'))).toHaveLength(2);
    // Mutant "no ownerId": a teacher sees every quiz (Q10 A), so the filter must be explicit in both requests.
    for (const path of ['/api/chapters', '/api/quizzes']) {
      const draft = api.requests(path).filter(isDraft);
      expect(draft).toHaveLength(1);
      expect(draft[0]!.searchParams.get('ownerId')).toBe('alice-sub');
      expect(draft[0]!.searchParams.get('sortBy')).toBe('updated');
      expect(draft[0]!.searchParams.get('sortDir')).toBe('desc');
    }
  });

  it('"Nově odevzdané kvízy": results of other users per quiz with the average and the worst question; the teacher’s own attempts are left out', async () => {
    results = () =>
      json(
        page([
          result('r1', 'q1', 'Kosti stehna', { userId: 'bart-sub', userName: 'bart' }),
          result('r2', 'q9', 'Můj vlastní pokus', { userId: 'alice-sub' }),
          result('r3', 'q1', 'Kosti stehna', { userId: 'erik-sub', userName: 'erik' }),
          result('r4', 'q2', 'Kosti pánve', { userId: 'bart-sub', userName: 'bart' }),
        ]),
      );
    overviews = (u) =>
      u.searchParams.get('quizId') === 'q2'
        ? json(overview('q2', { quizName: 'Kosti pánve', attemptCount: 3, averagePercentage: 81, questions: [] }))
        : json(overview('q1'));
    renderDashboard();
    const submitted = block('submitted.title');
    await within(submitted).findByText(/^72\s?%$/);
    const items = within(submitted).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    // #662: the numbers stand in named columns, not in the name or in a sentence.
    const numbers = (item: HTMLElement) =>
      within(item)
        .queryAllByRole('term')
        .map((term) => [term.textContent, term.nextElementSibling!.textContent!.replace(/\s/g, ' ')]);
    expect(numbers(items[0]!)).toEqual([
      [t('submitted.stats.count'), '14'],
      [t('submitted.stats.average'), expect.stringMatching(/^72 ?%$/)],
      [t('submitted.stats.worst'), expect.stringMatching(/^2\. \(38 ?%\)$/)],
    ]);
    expect(within(items[0]!).getByText('Kosti stehna')).toBeTruthy();
    expect(
      within(items[0]!)
        .getByRole('link', { name: t('linkLabel', { action: t('submitted.results'), name: 'Kosti stehna' }) })
        .getAttribute('href'),
    ).toBe('/quizzes/q1/results');
    expect(numbers(items[1]!)).toEqual([
      [t('submitted.stats.count'), '3'],
      [t('submitted.stats.average'), expect.stringMatching(/^81 ?%$/)],
    ]);
    expect(within(submitted).queryByText(/Můj vlastní pokus/)).toBeNull();
  });

  it('"Nově odevzdané kvízy" (#395, ASM-060): the server picks students’ results (learnersOnly=true), so a quiz only staff tried is not listed', async () => {
    // The stack: dana (teacher) and carol (admin) tried q5, bart submitted q1. Which result is a student's is the
    // server's stored fact; the response does not say it, so the fake API answers the filter as the server would.
    const staff = new Set(['dana-sub', 'carol-sub']);
    let all = [
      result('r1', 'q5', 'Jen zkouška', { userId: 'dana-sub', userName: 'dana', created: '2026-11-24T10:00:00Z' }),
      result('r2', 'q5', 'Jen zkouška', { userId: 'carol-sub', userName: 'carol', created: '2026-11-23T10:00:00Z' }),
      result('r3', 'q1', 'Kosti stehna', { userId: 'bart-sub', userName: 'bart' }),
    ];
    results = (u) =>
      json(page(u.searchParams.get('learnersOnly') === 'true' ? all.filter((r) => !staff.has(r.userId)) : all));
    const view = renderDashboard();
    const submitted = block('submitted.title');
    await within(submitted).findByText(/^72\s?%$/);
    expect(within(submitted).getAllByRole('listitem')).toHaveLength(1);
    expect(within(submitted).queryByText(/Jen zkouška/)).toBeNull();
    expect(api.requests('/api/results').map((u) => u.searchParams.get('learnersOnly'))).toEqual(['true']);
    expect(api.requests('/api/results/overview').map((u) => u.searchParams.get('quizId'))).toEqual(['q1']);

    // A student's submission of q5 brings it in, newest first.
    view.unmount();
    all = [
      result('r4', 'q5', 'Jen zkouška', { userId: 'bert-sub', userName: 'bert', created: '2026-11-25T10:00:00Z' }),
      ...all,
    ];
    renderDashboard();
    const again = block('submitted.title');
    await waitFor(() => expect(within(again).getAllByRole('listitem')).toHaveLength(2));
    expect(within(again).getAllByRole('listitem')[0]!.textContent).toContain('Jen zkouška');
  });

  it('"Vyžaduje pozornost": quizzes with findings and chapters with broken links (hasIssues=true, 2 calls), newest first, each with its count and a link to fix it', async () => {
    quizzes = (u) =>
      isIssues(u)
        ? json(page([quiz('q7', 'Kosti pánve', { issueCount: 2, updated: '2026-11-20T10:00:00Z' })]))
        : json(page([]));
    chapters = (u) =>
      isIssues(u)
        ? json(page([chapter('c7', 'Svaly zad', { issueCount: 3, updated: '2026-11-25T10:00:00Z' })]))
        : json(page([]));
    renderDashboard();
    const attention = await answeredAttention();
    const links = await within(attention).findAllByRole('link', { name: new RegExp(`^${t('attention.fix')}`) });
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/chapters/c7/edit', '/quizzes/q7/edit']);
    expect(within(attention).getByText(t('attention.item', { name: 'Kosti pánve', count: 2 }))).toBeTruthy();
    expect(within(attention).getByText(t('attention.chapterItem', { name: 'Svaly zad', count: 3 }))).toBeTruthy();
    expect(within(attention).getByText(t('attention.chapterHint'))).toBeTruthy();
    // The count holds lost main areas too (#615): neither line may speak of links in the text alone.
    expect(t('attention.chapterHint')).toContain('hlavní oblast');
    expect(t('attention.chapterItem', { name: 'Svaly zad', count: 1 })).not.toContain('odkaz');
    for (const path of ['/api/quizzes', '/api/chapters']) {
      const issues = api.requests(path).filter(isIssues);
      expect(issues, path).toHaveLength(1);
      expect(issues[0]!.searchParams.get('size')).toBe('5');
      expect(issues[0]!.searchParams.get('sortBy')).toBe('updated');
      // The filter is the server's (owner, quiz.list-issues / chapter.list-issues): no ownerId is sent.
      expect(issues[0]!.searchParams.get('ownerId')).toBeNull();
    }
  });

  it('NAV-010: the totals come from the listings, not from the rows on the page; "Zobrazit všechny (N)" opens the filtered lists', async () => {
    quizzes = (u) =>
      isIssues(u)
        ? json(
            page(
              [1, 2, 3, 4, 5].map((i) => quiz(`q${i}`, `Kvíz ${i}`, { issueCount: 1 })),
              12,
            ),
          )
        : json(page([]));
    chapters = (u) => (isIssues(u) ? json(page([chapter('c1', 'Kapitola', { issueCount: 1 })], 1)) : json(page([])));
    renderDashboard();
    const attention = await answeredAttention();
    const all = await within(attention).findByRole('link', { name: t('attention.allQuizzes', { count: 12 }) });
    expect(all.getAttribute('href')).toBe('/quizzes?issues=1');
    expect(
      within(attention)
        .getByRole('link', { name: t('attention.allChapters', { count: 1 }) })
        .getAttribute('href'),
    ).toBe('/chapters?issues=1');
    expect(within(attention).getByText(t('attention.total', { count: 13 }))).toBeTruthy();
    // Five rows in all (the newest of both lists), not 6.
    expect(within(attention).getAllByRole('listitem')).toHaveLength(5);
  });

  it('NAV-010: a list without problems gets no link; the empty state only when both are empty', async () => {
    chapters = (u) => (isIssues(u) ? json(page([chapter('c1', 'Kapitola', { issueCount: 1 })])) : json(page([])));
    renderDashboard();
    const attention = await answeredAttention();
    expect(await within(attention).findByRole('link', { name: t('attention.allChapters', { count: 1 }) })).toBeTruthy();
    expect(within(attention).queryByRole('link', { name: /kvízy/i })).toBeNull();
    expect(within(attention).queryByText(t('attention.empty'))).toBeNull();
  });
});

// #1059: the overview has a row per wording of a question; only the current ones are judged, by the number the
// question has in the quiz now.
describe('teacher overview: the worst question of a quiz with changed questions (#1059, ASM-080)', () => {
  const row = (number: number, correctShare: number, earlierWording = false) => ({
    questionId: `q${number}`,
    number,
    wordingId: `w${number}-${String(earlierWording)}`,
    earlierWording,
    questionText: 'Otázka',
    type: 'SINGLE_CHOICE',
    resultCount: 2,
    correctShare,
    unansweredShare: 0,
  });
  const worstOf = async (questions: unknown[]) => {
    results = () => json(page([result('r1', 'q1', 'Kosti stehna', { userId: 'erik-sub', userName: 'erik' })]));
    overviews = () => json(overview('q1', { questions }));
    renderDashboard();
    const submitted = block('submitted.title');
    await within(submitted).findByText(/^72\s?%$/);
    const term = within(submitted).queryByText(t('submitted.stats.worst'));
    return term?.nextElementSibling?.textContent?.replace(/\s/g, ' ') ?? null;
  };

  it('an earlier wording is neither judged nor counted as a question', async () => {
    const worst = await worstOf([row(1, 1), row(1, 0, true), row(2, 0.5), row(3, 0, true)]);
    expect(worst).toMatch(/^2\. \(50 ?%\)$/);
  });

  it('the number is that of the question in the quiz now, also past a question nobody answered', async () => {
    expect(await worstOf([row(2, 0.9), row(4, 0.25)])).toMatch(/^4\. \(25 ?%\)$/);
  });

  it('says nothing of a worst question when no current wording has answers', async () => {
    expect(await worstOf([row(1, 0, true), row(2, 0, true)])).toBeNull();
  });
});

describe('teacher overview: where "Vyžaduje pozornost" stands (#662, NAV-016)', () => {
  it('reports something: first of all blocks', async () => {
    quizzes = oneFinding;
    renderDashboard();
    await within(await answeredAttention()).findByRole('link', { name: new RegExp(`^${t('attention.fix')}`) });
    expect(order()).toEqual(titles('attention', 'drafts', 'submitted', 'courses'));
  });

  it('nothing to report: after the drafts and the submitted quizzes', async () => {
    renderDashboard();
    await settled();
    expect(order()).toEqual(titles('drafts', 'submitted', 'attention', 'courses'));
  });

  it('until it answers, the blocks wait unseen under one loading message, whatever else has arrived', async () => {
    const gate = held(oneFinding);
    quizzes = gate.handler;
    renderDashboard();
    expect(await screen.findByText(t('loadingAll'))).toBeTruthy();
    await within(block('courses.title')).findByText(t('courses.emptyTeacher'));
    expect(screen.getByText(t('loadingAll'))).toBeTruthy();
    gate.open();
    await within(await answeredAttention()).findByRole('link', { name: new RegExp(`^${t('attention.fix')}`) });
    expect(screen.queryByText(t('loadingAll'))).toBeNull();
    expect(order()).toEqual(titles('attention', 'drafts', 'submitted', 'courses'));
  });

  it('a slow answer: the others are shown after a while and the block does not move when it comes late', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const gate = held(oneFinding);
      quizzes = gate.handler;
      renderDashboard();
      await screen.findByText(t('loadingAll'));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.queryByText(t('loadingAll'))).toBeNull();
      const attention = block('attention.title');
      expect(within(attention).getByText(t('loading', { title: t('attention.title') }))).toBeTruthy();
      // The drafts' quizzes come from the same held path.
      gate.open();
      await within(attention).findByRole('link', { name: new RegExp(`^${t('attention.fix')}`) });
      expect(order()).toEqual(titles('drafts', 'submitted', 'attention', 'courses'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failure stays in place; a retry that brings findings moves the block first and the keyboard with it', async () => {
    quizzes = (u) => (isIssues(u) ? problem(500) : json(page([])));
    renderDashboard();
    const retry = await within(await answeredAttention()).findByRole('button', { name: t('error.retry') });
    expect(order()).toEqual(titles('drafts', 'submitted', 'attention', 'courses'));
    quizzes = oneFinding;
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(order()[0]).toBe(t('attention.title')));
    await within(block('attention.title')).findByRole('link', { name: new RegExp(`^${t('attention.fix')}`) });
    expect(order()).toEqual(titles('attention', 'drafts', 'submitted', 'courses'));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('heading', { name: t('attention.title') })),
    );
  });
});

describe('teacher overview: after a retry and on return (#662, NAV-016)', () => {
  it('a retry that brings nothing to report is over: a later refetch moves neither the block nor the keyboard', async () => {
    quizzes = (u) => (isIssues(u) ? problem(500) : json(page([])));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderDashboard(client);
    const retry = await within(await answeredAttention()).findByRole('button', { name: t('error.retry') });
    quizzes = empty;
    retry.focus();
    fireEvent.click(retry);
    await within(block('attention.title')).findByText(t('attention.empty'));
    (document.activeElement as HTMLElement).blur();
    quizzes = oneFinding;
    await act(() => client.invalidateQueries());
    await within(block('attention.title')).findByRole('link', { name: new RegExp(`^${t('attention.fix')}`) });
    expect(order()).toEqual(titles('drafts', 'submitted', 'attention', 'courses'));
    expect(document.activeElement).toBe(document.body);
  });

  it('a retry by pointer in WebKit (focus on <main>) that brings findings takes the keyboard and the view along', async () => {
    quizzes = (u) => (isIssues(u) ? problem(500) : json(page([])));
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      renderDashboard();
      const retry = await within(await answeredAttention()).findByRole('button', { name: t('error.retry') });
      const gate = held(oneFinding);
      quizzes = gate.handler;
      fireEvent.click(retry);
      // The press landed on <main>, as where a click gives a button no focus.
      screen.getByRole('main').focus();
      gate.open();
      await waitFor(() => expect(order()[0]).toBe(t('attention.title')));
      const heading = screen.getByRole('heading', { name: t('attention.title') });
      await waitFor(() => expect(document.activeElement).toBe(heading));
      expect(scrolled.mock.contexts).toContain(heading);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('on return the cached answer decides the place; "all in order" first keeps the panel of that place', async () => {
    quizzes = oneFinding;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderDashboard(client);
    await within(await answeredAttention()).findByRole('link', { name: new RegExp(`^${t('attention.fix')}`) });
    view.unmount();
    quizzes = empty;
    renderDashboard(client);
    expect(screen.queryByText(t('loadingAll'))).toBeNull();
    await within(block('attention.title')).findByText(t('attention.empty'));
    expect(order()).toEqual(titles('attention', 'drafts', 'submitted', 'courses'));
    expect(block('attention.title').className).not.toMatch(/line/);
  });

  it('a refetch of a quiz’s numbers that fails leaves the loaded ones alone, with no date over them', async () => {
    results = () => json(page([result('r1', 'q1', 'Kosti stehna', { userId: 'bart-sub' })]));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderDashboard(client);
    await settled();
    const row = () => within(block('submitted.title')).getByRole('listitem');
    await waitFor(() => expect(within(row()).getAllByRole('term')).toHaveLength(3));
    overviews = () => problem(500);
    await act(() => client.invalidateQueries());
    await waitFor(() =>
      expect(
        client
          .getQueryCache()
          .getAll()
          .filter((q) => q.state.status === 'error'),
      ).toHaveLength(1),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(within(row()).getAllByRole('term')).toHaveLength(3);
    expect(row().textContent).not.toContain(t('submitted.last', { when: '' }).trim());
  });

  it('all in order in its later place is one line', async () => {
    renderDashboard();
    expect((await answeredAttention()).className).toMatch(/line/);
  });

  it('offline, the note counts every block, "Moje kurzy" too', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderDashboard(client);
    await settled();
    view.unmount();
    client.removeQueries({ predicate: (q) => String(q.queryKey[0]).includes('courses') });
    onlineManager.setOnline(false);
    try {
      renderDashboard(client);
      expect(await screen.findByText(t('offline.title'))).toBeTruthy();
    } finally {
      act(() => onlineManager.setOnline(true));
    }
  });

  it('on return a block that failed and is asked again does not hold the overview back', async () => {
    results = () => problem(500);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderDashboard(client);
    await within(block('submitted.title')).findByRole('alert');
    view.unmount();
    results = () => new Promise<Response>(() => undefined);
    renderDashboard(client);
    expect(screen.queryByText(t('loadingAll'))).toBeNull();
    expect(within(block('submitted.title')).getByText(t('loading', { title: t('submitted.title') }))).toBeTruthy();
  });
});

describe('teacher overview: Moje kurzy (PV-4, CRS-030)', () => {
  it('only the courses alice owns (mine=true), never one of another teacher, with state, chapters and a link', async () => {
    courses = coursesOf;
    renderDashboard();
    const courses1 = block('courses.title');
    const link = await within(courses1).findByRole('link', {
      name: t('linkLabel', { action: t('courses.open'), name: 'Mozek' }),
    });
    expect(link.getAttribute('href')).toBe('/courses/k1');
    expect(within(courses1).getAllByRole('listitem')).toHaveLength(2);
    expect(within(courses1).queryByText(/Srdce \(Dana\)/)).toBeNull();
    expect(within(courses1).getByText(`${t('courses.chapters', { count: 2 })} · ${t('courses.draft')}`)).toBeTruthy();
    expect(
      within(courses1).getByText(`${t('courses.chapters', { count: 1 })} · ${t('courses.published')}`),
    ).toBeTruthy();
    expect(
      within(courses1)
        .getByRole('link', { name: t('courses.all', { count: 2 }) })
        .getAttribute('href'),
    ).toBe('/courses');
    const asked = api.requests('/api/courses');
    expect(asked).toHaveLength(1);
    expect(asked[0]!.searchParams.get('mine')).toBe('true');
    expect(asked[0]!.searchParams.get('size')).toBe('5');
  });
});

describe('teacher overview: empty states, errors, calls (NAV-005, R55)', () => {
  it('every block has its own empty state; with no drafts the way to a model, a chapter and a quiz (#855)', async () => {
    renderDashboard();
    await settled();
    for (const key of ['drafts', 'submitted', 'attention'])
      expect(within(block(`${key}.title`)).getByText(t(`${key}.empty`))).toBeTruthy();
    expect(within(block('courses.title')).getByText(t('courses.emptyTeacher'))).toBeTruthy();
    expect(
      within(block('courses.title'))
        .getByRole('link', { name: t('courses.create') })
        .getAttribute('href'),
    ).toBe('/courses/new');
    const ways = within(block('drafts.title')).getAllByRole('link');
    expect(ways.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      [t('drafts.newModel'), '/models/new'],
      [t('drafts.newChapter'), '/chapters/new'],
      [t('drafts.newQuiz'), '/quizzes/new'],
    ]);
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
  });

  it('a failing block shows its own error; an overview that fails costs only its row’s numbers', async () => {
    quizzes = (u) => (isIssues(u) ? problem(500) : json(page([])));
    results = () => json(page([result('r1', 'q1', 'Kosti stehna', { userId: 'bart-sub' })]));
    overviews = () => problem(500);
    chapters = (u) => (isDraft(u) ? json(page([chapter('c1', 'Svaly stehna', { state: 'draft' })])) : json(page([])));
    renderDashboard();
    const attention = await answeredAttention();
    expect((await within(attention).findByRole('alert')).textContent).toContain(
      t('error.title', { title: t('attention.title') }),
    );
    expect(await within(block('drafts.title')).findByRole('link', { name: /Svaly stehna/ })).toBeTruthy();
    const submitted = block('submitted.title');
    expect(await within(submitted).findByRole('link', { name: new RegExp(`^${t('submitted.results')}`) })).toBeTruthy();
    expect(within(submitted).getByText(/Kosti stehna/)).toBeTruthy();
    // No numbers: the date stands instead, in the room the unseen stand-ins keep, so the row does not shrink.
    const row = within(submitted).getByRole('listitem');
    await waitFor(() => expect(row.textContent).toContain(t('submitted.last', { when: '' }).trim()));
    expect(within(row).queryAllByRole('term')).toHaveLength(0);
    expect(row.querySelector('dl[aria-hidden="true"]')).not.toBeNull();
    // Retry of the failed block.
    quizzes = (u) => (isIssues(u) ? json(page([quiz('q7', 'Kosti pánve', { issueCount: 1 })])) : json(page([])));
    fireEvent.click(within(attention).getByRole('button', { name: t('error.retry') }));
    await waitFor(() => expect(order()[0]).toBe(t('attention.title')));
    expect(
      within(block('attention.title')).getByRole('link', { name: new RegExp(`^${t('attention.fix')}`) }),
    ).toBeTruthy();
  });

  it('R55: at most 2 overviews and 8 calls in all (two for "Vyžaduje pozornost"), whatever the results contain; no student-only calls', async () => {
    results = () =>
      json(
        page(
          [1, 2, 3, 4, 5, 6].map((i) =>
            result(`r${i}`, `q${i}`, `Kvíz ${i}`, { userId: 'bart-sub', userName: 'bart' }),
          ),
        ),
      );
    quizzes = (u) =>
      isIssues(u)
        ? json(page([quiz('q7', 'Rozbitý', { issueCount: 1 })]))
        : json(page([quiz('q8', 'Koncept', { state: 'draft' })]));
    chapters = () => json(page([chapter('c1', 'Koncept kapitoly', { state: 'draft' })]));
    renderDashboard();
    await within(block('submitted.title')).findAllByText(t('submitted.stats.average'));
    await settled();
    expect(api.requests('/api/results/overview')).toHaveLength(2);
    expect(api.requests('/api/chapters').filter(isIssues)).toHaveLength(1);
    expect(api.requests('/api/quizzes').filter(isIssues)).toHaveLength(1);
    expect(api.all().length).toBe(8);
    expect(api.all().length).toBeLessThanOrEqual(8);
    expect(api.requests('/api/courses')).toHaveLength(1);
    const rows = within(block('submitted.title')).getAllByRole('listitem');
    expect(rows).toHaveLength(5);
    for (const p of ['/api/chapters/reading-progress', '/api/attempts/mine']) expect(api.requests(p)).toHaveLength(0);
  });
});
