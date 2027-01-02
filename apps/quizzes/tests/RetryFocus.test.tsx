// @vitest-environment jsdom
// #443: a successful "Zkusit znovu" of a page whose whole content was an error (the quiz, its editor, its results
// overview) or of a listing (the quizzes, the results) puts the keyboard on the page's h1 (the shell's PAGE_TITLE_ID,
// tabIndex -1); one that fails again on the new "Zkusit znovu"; nothing moves while the retry is pending, and a recovery
// nobody pressed for never moves the focus. Real TanStack queries with held reads, so a retry passes through `pending`.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { DraftRecord, DraftStore } from '@mish/ui/local-draft';
import { PAGE_TITLE_ID } from '@mish/ui/page';
import { fakeAuth, tokensFor } from './auth';
import { loadI18n, remote, testQueryClient } from './render';

// jsdom has no IndexedDB: the editor's local draft gets a memory store.
const drafts = vi.hoisted(() => ({ store: null as null | (DraftStore & { data: Map<string, DraftRecord> }) }));
vi.mock('@mish/ui/local-draft', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mish/ui/local-draft')>();
  drafts.store = actual.createMemoryStore();
  return { ...actual, useLocalDraft: (o: object) => actual.useLocalDraft({ ...o, store: drafts.store! } as never) };
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const unavailable = () => json({ type: 'about:blank', title: 'down', status: 503, code: 'SERVICE_UNAVAILABLE' }, 503);

const quiz = {
  id: 'q1',
  name: 'Kosti stehna',
  description: null,
  chapterId: null,
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: false,
  state: 'draft',
  version: 3,
  ownerId: 'alice-sub',
  creatorName: 'alice',
  ownerName: 'alice',
  questionCount: 0,
  maxScore: 0,
  hasTextureQuestion: false,
  issues: [],
  questions: [],
};
const overview = {
  quizId: 'q1',
  quizName: 'Kosti stehna',
  attemptCount: 0,
  studentCount: 0,
  averagePercentage: null,
  analysisBasis: 'first-attempt',
  distribution: [],
  questions: [],
};

/** Paths that answer 503 now; the path whose next reads wait for `release` (the retry stays pending meanwhile). */
let failing: Set<string>;
/** The editor's read answers 403 (the quiz is someone else's now). */
let forbidden = false;
/** Paths that answer 404 now (the resource is gone). */
let gone: Set<string>;
let held: { path: string; gate: Promise<void> } | null;
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (method === 'GET' && held?.path === url.pathname) await held.gate;
  if (method === 'GET' && failing.has(url.pathname)) return unavailable();
  if (method === 'GET' && forbidden && url.pathname === '/api/quizzes/q1/with-answers')
    return json({ type: 'about:blank', title: 'forbidden', status: 403, code: 'FORBIDDEN' }, 403);
  if (method === 'GET' && gone.has(url.pathname))
    return json({ type: 'about:blank', title: 'nf', status: 404, code: 'NOT_FOUND' }, 404);
  switch (`${method} ${url.pathname}`) {
    case 'GET /api/quizzes':
      return json({ total: 1, page: 0, size: 20, elements: [{ id: 'q1', name: quiz.name, state: 'draft' }] });
    case 'GET /api/quizzes/q1':
    case 'GET /api/quizzes/q1/with-answers':
      return json(quiz);
    case 'GET /api/results/overview':
      return json(overview);
    case 'GET /api/results':
      return json({ total: 0, page: 0, size: 20, elements: [] });
    case 'GET /api/chapters':
    case 'GET /api/models':
    case 'GET /api/groups':
    case 'GET /api/courses':
      return json({ total: 0, page: 0, size: 20, elements: [] });
    default:
      return json({ type: 'about:blank', title: 'nf', status: 404, code: 'NOT_FOUND' }, 404);
  }
});
const reads = (path: string) =>
  fetchSpy.mock.calls.filter(
    ([u, init]) => (init?.method ?? 'GET') === 'GET' && new URL(String(u), 'https://app').pathname === path,
  ).length;

let i18n: I18n;

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  failing = new Set();
  gone = new Set();
  forbidden = false;
  held = null;
  drafts.store!.data.clear();
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

const RETRY = 'Zkusit znovu';
const pageTitle = () => document.getElementById(PAGE_TITLE_ID);
const retryButton = () => screen.getByRole('button', { name: RETRY });
const pressRetry = async () => {
  const user = userEvent.setup();
  retryButton().focus();
  await user.keyboard('{Enter}');
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const hold = (path: string) => {
  let release: () => void = () => undefined;
  held = { path, gate: new Promise<void>((resolve) => (release = resolve)) };
  return () => {
    held = null;
    release();
  };
};

const places = [
  { name: 'the quiz', url: '/quizzes/q1', api: '/api/quizzes/q1' },
  { name: 'the quiz editor', url: '/quizzes/q1/edit', api: '/api/quizzes/q1/with-answers' },
  { name: 'the results overview', url: '/quizzes/q1/results', api: '/api/results/overview' },
  { name: 'the quizzes', url: '/quizzes', api: '/api/quizzes' },
  { name: 'the results', url: '/quizzes/results', api: '/api/results' },
];

describe.each(places)('#443 "Zkusit znovu" on $name: the page h1', ({ url, api }) => {
  it('a successful retry puts the keyboard on the h1 once the page is shown, not while it is pending', async () => {
    failing.add(api);
    render(remote(i18n, url));
    await screen.findByRole('button', { name: RETRY });
    failing.delete(api);
    const release = hold(api);
    await pressRetry();
    await waitFor(() => expect(screen.queryByRole('button', { name: RETRY })).toBeNull());
    await settle();
    expect(document.activeElement).toBe(document.body);
    release();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(pageTitle());
  });

  it('a retry that fails again puts the keyboard on the new "Zkusit znovu"', async () => {
    failing.add(api);
    render(remote(i18n, url));
    await screen.findByRole('button', { name: RETRY });
    const before = reads(api);
    const release = hold(api);
    await pressRetry();
    await waitFor(() => expect(screen.queryByRole('button', { name: RETRY })).toBeNull());
    release();
    await waitFor(() => expect(reads(api)).toBe(before + 1));
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(retryButton());
  });

  it('a recovery in the background leaves the focus alone', async () => {
    failing.add(api);
    const queryClient = testQueryClient();
    render(remote(i18n, url, queryClient));
    await screen.findByRole('button', { name: RETRY });
    failing.delete(api);
    expect(document.activeElement).toBe(document.body);
    await act(() => queryClient.refetchQueries());
    await waitFor(() => expect(screen.queryByRole('button', { name: RETRY })).toBeNull());
    await settle();
    expect(document.activeElement).toBe(document.body);
  });
});

describe('#443 "Zkusit znovu" that ends on a page without a retry', () => {
  it('the quiz editor: an outage, then the retry answers 404 (the quiz is gone): the keyboard goes to the h1', async () => {
    const api = '/api/quizzes/q1/with-answers';
    failing.add(api);
    render(remote(i18n, '/quizzes/q1/edit'));
    await screen.findByRole('button', { name: RETRY });
    failing.delete(api);
    gone.add(api);
    const release = hold(api);
    await pressRetry();
    await waitFor(() => expect(screen.queryByRole('button', { name: RETRY })).toBeNull());
    await settle();
    expect(document.activeElement).toBe(document.body);
    release();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(pageTitle());
    expect(screen.queryByRole('button', { name: RETRY })).toBeNull();
  });

  it('the quiz editor: an outage, then the retry answers 403 (not the owner any more): the keyboard goes to the h1', async () => {
    const api = '/api/quizzes/q1/with-answers';
    failing.add(api);
    render(remote(i18n, '/quizzes/q1/edit'));
    await screen.findByRole('button', { name: RETRY });
    failing.delete(api);
    forbidden = true;
    const release = hold(api);
    await pressRetry();
    await waitFor(() => expect(screen.queryByRole('button', { name: RETRY })).toBeNull());
    release();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(pageTitle());
  });
});
