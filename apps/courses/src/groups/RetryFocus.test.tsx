// @vitest-environment jsdom
// #443: a successful "Zkusit znovu" of a group (its whole content was an error) or of the groups listing puts the
// keyboard on the page's h1 (the shell's PAGE_TITLE_ID, tabIndex -1); one that fails again on the new "Zkusit znovu";
// nothing moves while the retry is pending. Real TanStack queries with held reads, so a retry passes through `pending`.
// Moved with the group pages from the remote chapters (#457).
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { PAGE_TITLE_ID } from '@mish/ui/page';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const unavailable = () => json({ type: 'about:blank', title: 'down', status: 503, code: 'SERVICE_UNAVAILABLE' }, 503);
const notFound = () => json({ type: 'about:blank', title: 'nf', status: 404, code: 'NOT_FOUND' }, 404);

const group = {
  id: 'g1',
  name: 'Anatomie 1. ročník',
  description: null,
  version: 1,
  source: 'manual',
  ownerId: 'alice-sub',
  memberCount: 0,
  members: [],
  joinCode: null,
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
    case 'GET /api/groups':
      return json({ total: 1, page: 0, elements: [{ id: 'g1', name: group.name, source: 'manual', memberCount: 0 }] });
    case 'GET /api/groups/g1':
      return json(group);
    default:
      return notFound();
  }
});
const reads = (path: string) =>
  fetchSpy.mock.calls.filter(
    ([u, init]) => (init?.method ?? 'GET') === 'GET' && new URL(String(u), 'https://app').pathname === path,
  ).length;

let i18n: I18n;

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

const RETRY = 'Zkusit znovu';
const pageTitle = () => document.getElementById(PAGE_TITLE_ID);
const retryButton = () => screen.getByRole('button', { name: RETRY });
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
  { name: 'a group', url: '/courses/groups/g1', api: '/api/groups/g1', loaded: () => group.name },
  { name: 'the groups', url: '/courses/groups', api: '/api/groups', loaded: () => i18n.t('groups:list.title') },
];

describe.each(places)('#443 "Zkusit znovu" on $name: the page h1', ({ url, api, loaded }) => {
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
    expect(pageTitle()?.textContent).toBe(loaded());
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
});
