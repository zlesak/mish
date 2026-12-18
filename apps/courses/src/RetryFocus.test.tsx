// @vitest-environment jsdom
// #443: a successful "Zkusit znovu" of a page whose whole content was an error (the course page, the editor) or of the
// listing puts the keyboard on the page's h1 (the shell's PAGE_TITLE_ID, tabIndex -1), not on <body>; one that fails
// again on the new "Zkusit znovu". Nothing moves while the retry is pending, and a recovery nobody pressed for never
// moves the focus. Real TanStack queries: the retry of a query without data goes back to `pending` (a skeleton).
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { PAGE_TITLE_ID } from '@mish/ui/page';
import { fakeAuth, tokensFor } from './test/auth';
import { loadI18n, remote, testQueryClient } from './test/render';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const unavailable = () => json({ type: 'about:blank', title: 'down', status: 503, code: 'SERVICE_UNAVAILABLE' }, 503);

const course = {
  id: 'K',
  name: 'Mozek',
  description: null,
  state: 'draft',
  version: 4,
  ownerIds: ['alice-sub'],
  creatorId: 'alice-sub',
  creatorName: 'Alice Učitelová',
  chapterIds: ['c1'],
  chapters: [{ chapterId: 'c1', name: 'Mozeček', state: 'published', accessible: true, ownedByCourseOwner: true }],
};

/** Paths that answer 503 now; the path whose next reads wait for `release` (the retry stays pending meanwhile). */
let failing: Set<string>;
let held: { path: string; gate: Promise<void> } | null;
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (method === 'GET' && held?.path === url.pathname) await held.gate;
  if (method === 'GET' && failing.has(url.pathname)) return unavailable();
  switch (`${method} ${url.pathname}`) {
    case 'GET /api/courses':
      return json({ total: 1, page: 0, elements: [{ ...course, chapters: undefined }] });
    case 'GET /api/courses/K':
      return json(course);
    case 'GET /api/courses/K/access-grants':
      return json([]);
    case 'GET /api/chapters':
    case 'GET /api/groups':
    case 'GET /api/chapters/reading-progress':
      return json({ total: 0, page: 0, elements: [] });
    case 'GET /api/users/teachers':
      return json([]);
    default:
      return json({ type: 'about:blank', title: 'nf', status: 404, code: 'NOT_FOUND' }, 404);
  }
});
const reads = (path: string) =>
  fetchSpy.mock.calls.filter(
    ([u, init]) => (init?.method ?? 'GET') === 'GET' && new URL(String(u), 'https://app').pathname === path,
  ).length;

let i18n: I18n;
const t = (key: string) => i18n.t(`courses:${key}`);

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice Učitelová')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  failing = new Set();
  held = null;
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});

const pageTitle = () => document.getElementById(PAGE_TITLE_ID);
const retryButton = () => screen.getByRole('button', { name: t('retry') });
const pressRetry = async () => {
  const user = userEvent.setup();
  retryButton().focus();
  await user.keyboard('{Enter}');
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
/** Holds the next reads of `path` until the returned `release`. */
const hold = (path: string) => {
  let release: () => void = () => undefined;
  held = { path, gate: new Promise<void>((resolve) => (release = resolve)) };
  return () => {
    held = null;
    release();
  };
};

const places = [
  { name: 'the course page', url: '/courses/K', api: '/api/courses/K', loaded: () => 'Mozek' },
  { name: 'the course editor', url: '/courses/K/edit', api: '/api/courses/K', loaded: () => 'Úprava kurzu: Mozek' },
  { name: 'the listing', url: '/courses', api: '/api/courses', loaded: () => t('list.title') },
];

describe.each(places)('#443 "Zkusit znovu" on $name', ({ url, api, loaded: loadedTitle }) => {
  it('a successful retry puts the keyboard on the page h1, once the loaded page is shown', async () => {
    failing.add(api);
    render(remote(i18n, url));
    await screen.findByRole('button', { name: t('retry') });
    failing.delete(api);
    await pressRetry();
    await waitFor(() => expect(pageTitle()?.textContent).toBe(loadedTitle()));
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(pageTitle());
  });

  it('a retry that fails again puts the keyboard on the new "Zkusit znovu"', async () => {
    failing.add(api);
    render(remote(i18n, url));
    await screen.findByRole('button', { name: t('retry') });
    const before = reads(api);
    // Held, so the retry passes through `pending` (a skeleton in place of the error and its button).
    const release = hold(api);
    await pressRetry();
    await waitFor(() => expect(screen.queryByRole('button', { name: t('retry') })).toBeNull());
    release();
    await waitFor(() => expect(reads(api)).toBe(before + 1));
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(retryButton());
  });
});

describe('#443 the page h1 after "Zkusit znovu" of the course page: pending and recoveries nobody pressed for', () => {
  it('no focus while the retry is pending; the h1 gets it once the course is shown', async () => {
    failing.add('/api/courses/K');
    render(remote(i18n, '/courses/K'));
    await screen.findByRole('button', { name: t('retry') });
    failing.delete('/api/courses/K');
    const release = hold('/api/courses/K');
    await pressRetry();
    expect(await screen.findByText(t('page.loading'))).toBeTruthy();
    await settle();
    expect(document.activeElement).toBe(document.body);
    release();
    await waitFor(() => expect(pageTitle()?.textContent).toBe('Mozek'));
    await waitFor(() => expect(document.activeElement).toBe(pageTitle()));
  });

  it('a retry that fails again after pending does not focus the h1; the new "Zkusit znovu" gets the keyboard', async () => {
    failing.add('/api/courses/K');
    render(remote(i18n, '/courses/K'));
    await screen.findByRole('button', { name: t('retry') });
    const release = hold('/api/courses/K');
    await pressRetry();
    expect(await screen.findByText(t('page.loading'))).toBeTruthy();
    release();
    await waitFor(() => expect(document.activeElement).toBe(retryButton()));
    expect(document.activeElement).not.toBe(pageTitle());
  });

  it('a recovery in the background (the course read again by itself) leaves the focus alone', async () => {
    failing.add('/api/courses/K');
    const queryClient = testQueryClient();
    render(remote(i18n, '/courses/K', queryClient));
    await screen.findByRole('button', { name: t('retry') });
    failing.delete('/api/courses/K');
    // The focus is lost already (a click on a blank spot): only a press may move it.
    expect(document.activeElement).toBe(document.body);
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(pageTitle()?.textContent).toBe('Mozek'));
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it('a retry that failed again does not take the focus when the course recovers later by itself', async () => {
    failing.add('/api/courses/K');
    const queryClient = testQueryClient();
    render(remote(i18n, '/courses/K', queryClient));
    await screen.findByRole('button', { name: t('retry') });
    await pressRetry();
    await waitFor(() => expect(document.activeElement).toBe(retryButton()));
    retryButton().blur();
    failing.delete('/api/courses/K');
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(pageTitle()?.textContent).toBe('Mozek'));
    await settle();
    expect(document.activeElement).toBe(document.body);
  });
});
