// @vitest-environment jsdom
import { cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, testQueryClient } from '../render';
import { QueryClient } from '@tanstack/react-query';
import csChapters from '../../../../packages/i18n/locales/cs/chapters.json';
import csPlayer from '../../../../packages/i18n/locales/cs/quiz-player.json';
import enChapters from '../../../../packages/i18n/locales/en/chapters.json';
import enPlayer from '../../../../packages/i18n/locales/en/quiz-player.json';

const cs = { chapters: csChapters, player: csPlayer };
const en = { chapters: enChapters, player: enPlayer };

// "Ověřte si znalosti" under the text of a chapter (M3-10, #48, #84, R46) over a fake API. The viewer is a stand-in.
vi.mock('../../src/reader/SceneView', () => ({ default: () => null }));

const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  version: 3,
  state: 'published',
  content: { blocks: [{ id: 's1', type: 'header', data: { text: 'Hlavice', level: 1 } }] as Record<string, unknown>[] },
};
const quiz = (id: string, name: string, timeLimit = 0) => ({
  id,
  name,
  state: 'published',
  chapterId: 'c1',
  timeLimit,
  questionCount: 8,
  maxScore: 15,
});
const result = {
  id: 'r1',
  quizId: 'q1',
  attemptId: 'a1',
  percentage: 60,
  totalScore: 9,
  maxScore: 15,
  created: '2026-11-26T21:01:00Z',
};

let quizzes: unknown[] = [];
/** How many the chapter has, when the answer holds only a part. */
let quizzesTotal: number | null = null;
let quizzesStatus = 200;
/** When set, the results request waits for this promise (results still loading). */
let resultsGate: Promise<void> | null = null;
/** The reader's running attempts. */
let running: unknown[] = [];
let results: unknown[] | null = null;
let attemptsStatus = 200;
/** When set, every read of the attempts and results waits for it. */
let readsGate: Promise<void> | null = null;
/** An attempt the read of the running ones closes (its time was over): its result is there only after that read. */
let closesOnRead = false;
/** When set, only the read of the running attempts waits for it. */
let attemptsGate: Promise<void> | null = null;
let closed = false;
let resultPercentage = 60;
let resultLimit: number | undefined;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/chapters/c1') return json(chapter);
  if (url.pathname === '/api/models/batch') return json([]);
  if (url.pathname === '/api/quizzes')
    return quizzesStatus === 200
      ? json({ elements: quizzes, total: quizzesTotal ?? quizzes.length, page: 0, size: 20 })
      : json({ type: 'about:blank', title: 'Down', status: quizzesStatus, code: 'SERVICE_UNAVAILABLE' }, quizzesStatus);
  if (url.pathname === '/api/attempts/mine') {
    if (readsGate) await readsGate;
    if (attemptsGate) await attemptsGate;
    if (closesOnRead) {
      // The close takes a moment: a read of the results made beside this one does not see it.
      await new Promise((resolve) => setTimeout(resolve, 30));
      closed = true;
    }
    return attemptsStatus === 200
      ? json(running)
      : json({ type: 'about:blank', title: 'Down', status: 503, code: 'SERVICE_UNAVAILABLE' }, attemptsStatus);
  }
  if (url.pathname === '/api/results') {
    if (resultsGate) await resultsGate;
    if (readsGate) await readsGate;
    if (closesOnRead && !closed) return json({ elements: [], total: 0, page: 0, size: 20 });
    return json({
      elements: results ?? [{ ...result, percentage: resultPercentage, passPercent: resultLimit }],
      total: 1,
      page: 0,
      size: 20,
    });
  }
  return json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);
});
const requests = (path: string) =>
  fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app')).filter((u) => u.pathname === path);

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:${key}`, options);

beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  // Lazy chunks of the reader, loaded once: the tests' waits measure the page, not a cold module import (gate load).
  await Promise.all([import('../../src/reader/ChapterReader'), import('../../src/reader/QuizSection')]);
  vi.stubGlobal('fetch', fetchSpy);
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    quizzes = [quiz('q1', 'Kosti stehna')];
    render(remote(i18n, '/chapters/c1'));
    await screen.findByRole('heading', { level: 2, name: t('reader.quizzes.title') });
  } finally {
    configure({ asyncUtilTimeout: previous });
    cleanup();
  }
}, 60_000);
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  quizzes = [];
  quizzesStatus = 200;
  quizzesTotal = null;
  resultsGate = null;
  resultPercentage = 60;
  running = [];
  results = null;
  attemptsStatus = 200;
  readsGate = null;
  attemptsGate = null;
  closesOnRead = false;
  closed = false;
});

describe('Ověřte si znalosti', () => {
  it('QZ-095: says her own limit instead of the quiz one', async () => {
    quizzes = [
      { ...quiz('q1', 'Kosti stehna', 20), ownTimeLimit: 40 },
      { ...quiz('q2', 'Pánev', 20), ownTimeLimit: 0 },
    ];
    render(remote(i18n, '/chapters/c1'));
    await screen.findByRole('link', { name: 'Pánev' });
    expect(document.body.textContent).toContain('váš čas 40 min');
    expect(document.body.textContent).toContain(t('reader.quizzes.ownNoLimit'));
    expect(document.body.textContent).not.toContain('20 min');
  });

  it('lists the published quizzes of the chapter with the latest result, from two requests (no N+1)', async () => {
    quizzes = [quiz('q1', 'Kosti stehna', 20), quiz('q2', 'Pánev')];
    render(remote(i18n, '/chapters/c1'));
    const section = (await screen.findByRole('heading', { level: 2, name: t('reader.quizzes.title') })).closest(
      'section',
    )!;
    const first = await within(section).findByRole('link', { name: 'Kosti stehna' });
    expect(first.getAttribute('href')).toBe('/quizzes/q1');
    expect(within(section).getByRole('link', { name: 'Pánev' }).getAttribute('href')).toBe('/quizzes/q2');
    const latest = await within(section).findByRole('link', { name: /60\s?%/ });
    expect(latest.getAttribute('href')).toBe('/quizzes/results/r1');
    expect(within(section).getByText(t('reader.quizzes.noResult'))).toBeTruthy();
    expect(within(section).getByText(/20 min/)).toBeTruthy();

    const list = requests('/api/quizzes');
    expect(list).toHaveLength(1);
    expect(list[0]!.searchParams.get('chapterId')).toBe('c1');
    expect(list[0]!.searchParams.get('state')).toBe('published');
    const results = requests('/api/results');
    expect(results).toHaveLength(1);
    expect(results[0]!.searchParams.get('latestPerQuiz')).toBe('true');
    expect(results[0]!.searchParams.get('chapterId')).toBe('c1');
  });

  it('#1058: a quiz with a date says it, and says when it has passed', async () => {
    const dueAt = '2027-01-15T22:59:00.000Z';
    quizzes = [
      { ...quiz('q1', 'Kosti stehna'), dueAt, pastDue: false },
      { ...quiz('q2', 'Pánev'), dueAt, pastDue: true },
    ];
    render(remote(i18n, '/chapters/c1'));
    const due = (key: string) => t(`reader.quizzes.${key}`, { date: '' }).trim();
    const first = (await screen.findByRole('link', { name: 'Kosti stehna' })).closest('li')!;
    expect(first.textContent).toContain(` · ${due('due')}`);
    expect(screen.getByRole('link', { name: 'Pánev' }).closest('li')!.textContent).toContain(due('pastDue'));
  });

  it('#1058: a date that closes the quiz is said to close it', async () => {
    const dueAt = '2027-01-15T22:59:00.000Z';
    quizzes = [
      { ...quiz('q1', 'Kosti stehna'), dueAt, pastDue: false, closeAfterDue: true },
      { ...quiz('q2', 'Pánev'), dueAt, pastDue: true, closeAfterDue: true },
    ];
    render(remote(i18n, '/chapters/c1'));
    const said = (key: string) => t(`reader.quizzes.${key}`, { date: '' }).trim();
    const row = async (name: string) => (await screen.findByRole('link', { name })).closest('li')!.textContent;
    expect(await row('Kosti stehna')).toContain(` · ${said('closes')}`);
    expect(await row('Pánev')).toContain(` · ${said('closed')}`);
  });

  it('#719: more quizzes than the section holds: it says so and links to all of them', async () => {
    quizzes = Array.from({ length: 20 }, (_, i) => quiz(`q${i + 1}`, `Kvíz ${i + 1}`));
    quizzesTotal = 26;
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByText(i18n.t('common:partial.quizzesOnly', { shown: 20, total: 26 }))).toBeTruthy();
    const all = screen.getByRole('link', { name: t('reader.quizzes.all', { count: 26 }) });
    expect(all.getAttribute('href')).toBe('/quizzes?chapter=c1&scope=all&state=published');
    // A latest result of any of them may be newer than those of the twenty shown.
    await vi.waitFor(() => expect(requests('/api/results')[0]!.searchParams.get('size')).toBe('100'));
  });

  it('while the results load, each quiz keeps the place of its result line (no layout shift)', async () => {
    let open: () => void = () => undefined;
    resultsGate = new Promise((resolve) => (open = resolve));
    quizzes = [quiz('q1', 'Kosti stehna'), quiz('q2', 'Pánev')];
    const { container } = render(remote(i18n, '/chapters/c1'));
    await screen.findByRole('link', { name: 'Pánev' });
    await vi.waitFor(() => expect(requests('/api/results')).toHaveLength(1));
    expect(container.querySelectorAll('li [data-pending]')).toHaveLength(2);
    open();
    await screen.findByRole('link', { name: /60\s?%/ });
    expect(container.querySelectorAll('[data-pending]')).toHaveLength(0);
  });

  it('the latest result is a whole percent rounded down, as on the result page (89.6 % → 89 %)', async () => {
    resultPercentage = 89.6;
    quizzes = [quiz('q1', 'Kosti stehna')];
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByRole('link', { name: /^89\s?%/ })).toBeTruthy();
  });

  it('#1021: the latest result is never rounded up to the limit of its attempt (79.6 % of 80 → 79 %)', async () => {
    resultPercentage = 79.6;
    resultLimit = 80;
    quizzes = [quiz('q1', 'Kosti stehna')];
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByRole('link', { name: /^79\s?%/ })).toBeTruthy();
    resultLimit = undefined;
    resultPercentage = 60;
  });

  it('a chapter without quizzes has no section, and nobody asks for results', async () => {
    render(remote(i18n, '/chapters/c1'));
    await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
    await vi.waitFor(() => expect(requests('/api/quizzes')).toHaveLength(1));
    // The empty answer has been handled when the section stays out for good.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('heading', { name: t('reader.quizzes.title') })).toBeNull();
    expect(requests('/api/results')).toHaveLength(0);
  });

  it('an outage of the quiz list says so with Zkusit znovu; the chapter text stays', async () => {
    quizzesStatus = 503;
    render(remote(i18n, '/chapters/c1'));
    const retry = await screen.findByRole('button', { name: t('common.retry') });
    expect(screen.getByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeTruthy();
    quizzesStatus = 200;
    quizzes = [quiz('q1', 'Kosti stehna')];
    await userEvent.click(retry);
    expect(await screen.findByRole('link', { name: 'Kosti stehna' })).toBeTruthy();
  });
});

describe('#1058 beside the quiz', () => {
  it('a started quiz is said to be started, with the way back to it, never "not filled in"', async () => {
    quizzes = [quiz('q1', 'Kosti stehna'), quiz('q2', 'Pánev')];
    results = [];
    running = [{ attemptId: 'a2', quizId: 'q2', quizName: 'Pánev', answeredCount: 1, questionCount: 8 }];
    render(remote(i18n, '/chapters/c1'));
    const back = await screen.findByRole('link', { name: t('reader.quizzes.resume') });
    expect(back.getAttribute('href')).toBe('/quizzes/q2/attempt');
    expect(back.closest('li')!.textContent).toContain('Pánev');
    expect(back.closest('li')!.textContent).toContain(t('reader.quizzes.running'));
    expect(back.closest('li')!.textContent).not.toContain(t('reader.quizzes.noResult'));
    expect(screen.getAllByText(t('reader.quizzes.noResult'))).toHaveLength(1);
  });

  it('a student reads what the teacher sees, in the words of the result', async () => {
    quizzes = [quiz('q1', 'Kosti stehna')];
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByText(t('reader.quizzes.teacherSees'))).toBeTruthy();
    for (const language of [cs, en]) {
      expect(language.chapters.reader.quizzes.teacherSees).toBe(language.player.result.teacherSees);
    }
  });
});

describe('#1058 what is said of the reader’s attempts is what was read now', () => {
  const noResult = () => screen.queryByText(t('reader.quizzes.noResult'));
  const startedText = () => screen.queryByText(t('reader.quizzes.running'));
  /** A cache that would serve what it holds for ever: only an explicit new read changes it. */
  const keeping = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

  it('back on the chapter after a start: nothing from the last visit is claimed while it is read again', async () => {
    quizzes = [quiz('q1', 'Kosti stehna')];
    results = [];
    const client = keeping();
    const { unmount } = render(remote(i18n, '/chapters/c1', client));
    await screen.findByText(t('reader.quizzes.noResult'));
    unmount();
    running = [{ attemptId: 'a1', quizId: 'q1' }];
    let open: () => void = () => undefined;
    readsGate = new Promise((resolve) => (open = resolve));
    const again = render(remote(i18n, '/chapters/c1', client));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    expect(noResult()).toBeNull();
    expect(again.container.querySelector('li [data-pending]')).not.toBeNull();
    open();
    expect(await screen.findByText(t('reader.quizzes.running'))).toBeTruthy();
    expect(noResult()).toBeNull();
    again.unmount();
    // Handed in: the started line of the last visit is not shown again.
    running = [];
    results = [result];
    readsGate = new Promise((resolve) => (open = resolve));
    render(remote(i18n, '/chapters/c1', client));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    expect(startedText()).toBeNull();
    open();
    expect(await screen.findByRole('link', { name: /60\s?%/ })).toBeTruthy();
    expect(startedText()).toBeNull();
  });

  it('a slow second read of the attempts beside a quick one of the results: nothing is claimed meanwhile', async () => {
    quizzes = [quiz('q1', 'Kosti stehna')];
    results = [];
    const client = keeping();
    const { unmount } = render(remote(i18n, '/chapters/c1', client));
    await screen.findByText(t('reader.quizzes.noResult'));
    unmount();
    running = [{ attemptId: 'a1', quizId: 'q1' }];
    let open: () => void = () => undefined;
    attemptsGate = new Promise((resolve) => (open = resolve));
    const again = render(remote(i18n, '/chapters/c1', client));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    // Long enough for a read of the results that did not wait.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(noResult()).toBeNull();
    expect(again.container.querySelector('li [data-pending]')).not.toBeNull();
    open();
    expect(await screen.findByText(t('reader.quizzes.running'))).toBeTruthy();
  });

  it('attempts that cannot be read: "not filled in" is not claimed, the way to the quiz stays', async () => {
    quizzes = [quiz('q1', 'Kosti stehna')];
    results = [];
    attemptsStatus = 503;
    const { container } = render(remote(i18n, '/chapters/c1', testQueryClient()));
    await vi.waitFor(() => expect(requests('/api/results')).toHaveLength(1));
    await vi.waitFor(() => expect(container.querySelector('li [data-pending]')).toBeNull());
    expect(noResult()).toBeNull();
    expect(screen.getByRole('link', { name: 'Kosti stehna' }).getAttribute('href')).toBe('/quizzes/q1');
  });

  it('an attempt closed by the read of the running ones shows as its result, not as "not filled in"', async () => {
    quizzes = [quiz('q1', 'Kosti stehna')];
    closesOnRead = true;
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByRole('link', { name: /60\s?%/ })).toBeTruthy();
    expect(noResult()).toBeNull();
  });
});

describe('#1057 at the end of the chapter it is said that a quiz follows', () => {
  it('on the last subchapter: a line under the text with a button that takes the keyboard to the quizzes', async () => {
    quizzes = [quiz('q1', 'Kosti stehna')];
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1?subchapter=s1'));
    const hint = await screen.findByText(t('reader.quizzes.ahead', { count: 1 }));
    const heading = await screen.findByRole('heading', { level: 2, name: t('reader.quizzes.title') });
    await user.click(within(hint.parentElement!).getByRole('button', { name: t('reader.quizzes.title') }));
    expect(document.activeElement).toBe(heading);
  });

  it('not before the last subchapter, and not without a quiz', async () => {
    quizzes = [quiz('q1', 'Kosti stehna')];
    // An introduction before the one subchapter, so the start is not the end.
    chapter.content.blocks.unshift({ id: 'p0', type: 'paragraph', data: { text: 'Úvodem.' } });
    onTestFinished(() => void chapter.content.blocks.shift());
    render(remote(i18n, '/chapters/c1'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    expect(screen.queryByText(t('reader.quizzes.ahead', { count: 1 }))).toBeNull();
    cleanup();
    quizzes = [];
    render(remote(i18n, '/chapters/c1?subchapter=s1'));
    await waitFor(() => expect(requests('/api/quizzes').length).toBeGreaterThan(1));
    expect(screen.queryByText(t('reader.quizzes.ahead', { count: 1 }))).toBeNull();
  });
});

describe('#441 a successful "Zkusit znovu" keeps the keyboard in "Ověřte si znalosti"', () => {
  /** Holds the next reads of the quizzes until `release` (React Query shows the retry as pending meanwhile). */
  let unhold: () => void = () => undefined;
  afterEach(() => unhold());
  const holdQuizzes = () => {
    const original = fetchSpy.getMockImplementation()!;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    fetchSpy.mockImplementation(async (input) => {
      if (new URL(String(input), 'https://app').pathname === '/api/quizzes') await gate;
      return original(input);
    });
    unhold = () => {
      release();
      fetchSpy.mockImplementation(original);
      unhold = () => undefined;
    };
    return unhold;
  };
  const heading = () => screen.queryByRole('heading', { level: 2, name: t('reader.quizzes.title') });

  it('the section and its heading stay while the retry is pending; the heading gets the focus once the quizzes are shown', async () => {
    quizzesStatus = 503;
    render(remote(i18n, '/chapters/c1'));
    const retry = await screen.findByRole('button', { name: t('common.retry') });
    const release = holdQuizzes();
    quizzesStatus = 200;
    quizzes = [quiz('q1', 'Kosti stehna')];
    retry.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('button', { name: t('common.retry') })).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(heading()).not.toBeNull();
    expect(document.activeElement).not.toBe(heading());
    release();
    expect(await screen.findByRole('link', { name: 'Kosti stehna' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(heading()));
  });

  it('a successful retry that finds no quizzes keeps the section, says so, and focuses its heading', async () => {
    quizzesStatus = 503;
    render(remote(i18n, '/chapters/c1'));
    const retry = await screen.findByRole('button', { name: t('common.retry') });
    quizzesStatus = 200;
    quizzes = [];
    retry.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText(t('reader.quizzes.empty'))).toBeTruthy();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(heading());
  });

  it('a retry pressed from the keyboard moves the focus to the heading of the section, not to the page', async () => {
    quizzesStatus = 503;
    render(remote(i18n, '/chapters/c1'));
    const retry = await screen.findByRole('button', { name: t('common.retry') });
    quizzesStatus = 200;
    quizzes = [quiz('q1', 'Kosti stehna')];
    retry.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('link', { name: 'Kosti stehna' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: t('reader.quizzes.title') }));
  });
});
