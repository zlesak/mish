// @vitest-environment jsdom
// #443: a successful "Zkusit znovu" of a page whose whole content was an error (a group, the chapter editor, the reader)
// or of a listing (the groups, the chapters) puts the keyboard on the page's h1 (the shell's PAGE_TITLE_ID, tabIndex
// -1), and "Hledat v obsahu" on the heading of its results; one that fails again on the new "Zkusit znovu"; nothing
// moves while the retry is pending. Real TanStack queries with held reads, so a retry passes through `pending`.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useImperativeHandle } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import type { DraftRecord, DraftStore } from '@mish/ui/local-draft';
import { PAGE_TITLE_ID } from '@mish/ui/page';
import type { ContentEditorProps } from './editor/adapter';
import { fakeAuth, tokensFor } from './test/auth';
import { loadI18n, remote, testQueryClient } from './test/render';

// The rich-text editor and the 3D scene are not under test (their own tests cover them).
vi.mock('./editor/content', () => ({
  ContentEditor: function FakeEditor(props: ContentEditorProps) {
    useImperativeHandle(props.ref, () => ({
      save: async () => ({ blocks: [] }),
      focusBlock: () => undefined,
      insertAreaLink: () => undefined,
    }));
    return <div role="textbox" aria-label={props.label} />;
  },
}));
vi.mock('./reader/SceneView', () => ({ default: () => <p>scene</p> }));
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
const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  version: 3,
  state: 'draft',
  ownerId: 'alice-sub',
  creatorId: 'alice-sub',
  modelIds: [],
  content: {
    blocks: [
      { id: 's1', type: 'header', data: { text: 'Hlavice', level: 1 } },
      { id: 'p1', type: 'paragraph', data: { text: 'Kulovitá hlavice.' } },
      { id: 's2', type: 'header', data: { text: 'Tělo kosti', level: 1 } },
      { id: 'p2', type: 'paragraph', data: { text: 'Tělo je prohnuté.' } },
    ],
  },
};
/** What the reading progress answers (null: 404, nothing read yet). */
let progress: null | { lastSubchapterId: string | null; readSubchapterIds: string[] };

/** Paths that answer 503 now; the path whose next reads wait for `release` (the retry stays pending meanwhile). */
let failing: Set<string>;
/** Paths that answer 404 now (the resource is gone). */
let gone: Set<string>;
let held: { path: string; gate: Promise<void> } | null;
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const method = init?.method ?? 'GET';
  if (method === 'GET' && held?.path === url.pathname) await held.gate;
  if (method === 'GET' && failing.has(url.pathname)) return unavailable();
  if (method === 'GET' && gone.has(url.pathname)) return notFound();
  switch (`${method} ${url.pathname}`) {
    case 'GET /api/groups':
      return json({ total: 1, page: 0, elements: [{ id: 'g1', name: group.name, source: 'manual', memberCount: 0 }] });
    case 'GET /api/groups/g1':
      return json(group);
    case 'GET /api/chapters':
      return json({ total: 1, page: 0, elements: [{ id: 'c1', name: chapter.name, state: 'draft' }] });
    case 'GET /api/chapters/c1':
      return json(chapter);
    case 'GET /api/chapters/c1/reading-progress':
      return progress ? json({ chapterId: 'c1', ...progress }) : notFound();
    case 'GET /api/search/chapters':
      return json([]);
    case 'GET /api/quizzes':
      return json({ elements: [], total: 0, page: 0, size: 20 });
    default:
      return notFound();
  }
});
const reads = (path: string) =>
  fetchSpy.mock.calls.filter(
    ([u, init]) => (init?.method ?? 'GET') === 'GET' && new URL(String(u), 'https://app').pathname === path,
  ).length;

let i18n: I18n;
const t = (key: string) => i18n.t(`chapters:${key}`);

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice Učitelová')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  failing = new Set();
  gone = new Set();
  held = null;
  progress = null;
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
  { name: 'a group', url: '/chapters/groups/g1', api: '/api/groups/g1', loaded: () => group.name },
  { name: 'the groups', url: '/chapters/groups', api: '/api/groups', loaded: () => i18n.t('groups:list.title') },
  { name: 'the chapter editor', url: '/chapters/c1/edit', api: '/api/chapters/c1', loaded: () => null },
  { name: 'the reader', url: '/chapters/c1', api: '/api/chapters/c1', loaded: () => chapter.name },
  { name: 'the chapters', url: '/chapters', api: '/api/chapters', loaded: () => t('page.title') },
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
    if (loaded()) expect(pageTitle()?.textContent).toBe(loaded());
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

describe('#443 the reader after "Zkusit znovu"', () => {
  it('opening where the reader left off (a redirect to the subchapter) still ends with the keyboard on the h1', async () => {
    progress = { lastSubchapterId: 's2', readSubchapterIds: ['s1'] };
    failing.add('/api/chapters/c1');
    render(remote(i18n, '/chapters/c1'));
    await screen.findByRole('button', { name: RETRY });
    failing.delete('/api/chapters/c1');
    await pressRetry();
    await waitFor(() => expect(pageTitle()?.textContent).toBe(chapter.name));
    await waitFor(() => expect(document.activeElement).toBe(pageTitle()));
    await settle();
    expect(document.activeElement).toBe(pageTitle());
  });

  it('a recovery in the background (the chapter read again by itself) leaves the focus alone', async () => {
    failing.add('/api/chapters/c1');
    const queryClient = testQueryClient();
    render(remote(i18n, '/chapters/c1', queryClient));
    await screen.findByRole('button', { name: RETRY });
    failing.delete('/api/chapters/c1');
    expect(document.activeElement).toBe(document.body);
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(pageTitle()?.textContent).toBe(chapter.name));
    await settle();
    expect(document.activeElement).toBe(document.body);
  });
});

describe.each([
  { name: 'the reader (its "not available" page)', url: '/chapters/c1' },
  { name: "the chapter editor (the shell's not found page)", url: '/chapters/c1/edit' },
])('#443 "Zkusit znovu" on $name that answers 404: a page without a retry', ({ url }) => {
  it('the keyboard goes to the h1 of that page, not to <body>, and not while the retry is pending', async () => {
    const api = '/api/chapters/c1';
    failing.add(api);
    render(remote(i18n, url));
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
});

describe('#443 "Zkusit znovu" of "Hledat v obsahu": the heading of the results', () => {
  const resultsHeading = () => screen.getByRole('heading', { level: 2, name: t('contentSearch.title') });

  it('a successful retry puts the keyboard on the heading of the results, not while it is pending', async () => {
    failing.add('/api/search/chapters');
    render(remote(i18n, '/chapters?q=kost&content=1'));
    await screen.findByRole('button', { name: RETRY });
    failing.delete('/api/search/chapters');
    const release = hold('/api/search/chapters');
    await pressRetry();
    expect(await screen.findByText(t('contentSearch.loading'))).toBeTruthy();
    await settle();
    expect(document.activeElement).toBe(document.body);
    release();
    expect(await screen.findByText(t('contentSearch.none.title'))).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(resultsHeading()));
  });

  it('a retry that fails again puts the keyboard on the new "Zkusit znovu"', async () => {
    failing.add('/api/search/chapters');
    render(remote(i18n, '/chapters?q=kost&content=1'));
    await screen.findByRole('button', { name: RETRY });
    const release = hold('/api/search/chapters');
    await pressRetry();
    expect(await screen.findByText(t('contentSearch.loading'))).toBeTruthy();
    release();
    await waitFor(() => expect(document.activeElement).toBe(retryButton()));
  });

  it('a recovery in the background leaves the focus alone', async () => {
    failing.add('/api/search/chapters');
    const queryClient = testQueryClient();
    render(remote(i18n, '/chapters?q=kost&content=1', queryClient));
    await screen.findByRole('button', { name: RETRY });
    failing.delete('/api/search/chapters');
    await act(() => queryClient.invalidateQueries());
    expect(await screen.findByText(t('contentSearch.none.title'))).toBeTruthy();
    await settle();
    expect(document.activeElement).toBe(document.body);
  });
});
