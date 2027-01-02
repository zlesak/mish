// @vitest-environment jsdom
// #669: a student's own reading progress in the list of chapters. One persona per file (@mish/auth is configured once);
// that teachers and admins ask for nothing is in ChapterList.test.tsx and ChapterList.admin.test.tsx.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { goTo, loadI18n, remote, shellQueryClient } from '../render';

let i18n: I18n;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const chapter = (id: string, description?: string) => ({
  id,
  name: `Kapitola ${id}`,
  ...(description ? { description } : {}),
  state: 'published',
  creatorName: 'alice',
  ownerName: 'alice',
  updated: '2026-11-26T10:00:00Z',
  modelIds: ['m1'],
});
const entry = (id: string, read: number, total: number) => ({
  chapter: chapter(id),
  progress: {
    chapterId: id,
    lastSubchapterId: 's0',
    readSubchapterIds: Array.from({ length: read }, (_, i) => `s${i}`),
    lastVisited: '2026-12-20T10:00:00Z',
  },
  subchapterCount: total,
});
// What bart has started: c2 half, c3 to the end, c4 had all its subchapters removed since; c1 never.
const started = [entry('c3', 4, 4), entry('c2', 3, 8), entry('c4', 0, 0), entry('c22', 1, 2)];

let chapters: ReturnType<typeof chapter>[];
let total: number;
let secondPage: ReturnType<typeof chapter>[];
let progressStatus: number;
/** A 200 that is not the API's answer (a proxy, a captive portal). */
let strangeAnswer: (() => Response) | undefined;
/** While set, progress answers wait for it. */
let hold: Promise<void> | undefined;
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/chapters/reading-progress') {
    await hold;
    if (progressStatus !== 200)
      return json({ type: 'x', title: 'x', status: progressStatus, code: 'X' }, progressStatus);
    if (strangeAnswer) return strangeAnswer();
    const asked = url.searchParams.getAll('chapterId');
    const elements = started.filter((e) => asked.includes(e.chapter.id));
    return json({ total: elements.length, page: 0, elements });
  }
  if (url.pathname === '/api/chapters') {
    const second = url.searchParams.get('page') === '1';
    // "Naposledy upravené" answers the same chapters the other way round.
    const first = url.searchParams.get('sortBy') === 'updated' ? [...chapters].reverse() : chapters;
    return json({ total, page: second ? 1 : 0, elements: second ? secondPage : first });
  }
  return json([]);
});
const asked = () =>
  fetchSpy.mock.calls
    .map(([u]) => new URL(String(u), 'https://app'))
    .filter((u) => u.pathname === '/api/chapters/reading-progress');
const row = (id: string) => screen.getByRole('link', { name: `Kapitola ${id}` }).closest('li')!;
/** What the row says about the progress, as a screen reader gets it: nothing hidden from it. */
const said = (id: string) => {
  const line = row(id).querySelector('[data-progress]:not([aria-hidden])');
  return line === null ? null : line.textContent;
};
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(key, values);
const words = (key: string, values: Record<string, unknown> = {}) =>
  `${t('chapters:list.yourProgress')} ${t(`common:reading.${key}`, values)}`;

beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  await import('../../src/list/ChapterList');
  vi.stubGlobal('fetch', fetchSpy);
});
beforeEach(() => {
  chapters = [chapter('c1'), chapter('c2', 'Popis dvojky'), chapter('c3'), chapter('c4')];
  total = 4;
  secondPage = [chapter('c21'), chapter('c22')];
  progressStatus = 200;
  strangeAnswer = undefined;
  hold = undefined;
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

describe('reading progress in the list of chapters, for a student (#669, CH-054)', () => {
  it('CH-054: each row says not started, read x of y or read, with an icon of its own; one request for the page', async () => {
    render(remote(i18n, '/chapters'));
    await screen.findByRole('link', { name: 'Kapitola c1' });
    await waitFor(() => expect(said('c3')).toBe(words('read')));
    expect(said('c1')).toBe(words('notStarted'));
    expect(said('c2')).toBe(words('reading', { read: 3, total: 8 }));
    // Nothing left to read in it: not "read 0 of 0".
    expect(said('c4')).toBe(words('notStarted'));
    const icons = ['c1', 'c2', 'c3'].map((id) => row(id).querySelector('[data-progress] svg[aria-hidden="true"]')!);
    expect(new Set(icons.map((icon) => icon.innerHTML)).size).toBe(3);
    // The description stays, with the progress under it.
    expect(row('c2').textContent).toContain('Popis dvojky');
    expect(asked()).toHaveLength(1);
    expect(asked()[0]!.searchParams.getAll('chapterId')).toEqual(['c1', 'c2', 'c3', 'c4']);
    expect(asked()[0]!.searchParams.get('size')).toBe('20');
  });

  it('CH-054: until the answer each row keeps a hidden line of the same kind and claims nothing', async () => {
    let answer = () => {};
    hold = new Promise((resolve) => (answer = resolve));
    render(remote(i18n, '/chapters'));
    await screen.findByRole('link', { name: 'Kapitola c1' });
    for (const id of ['c1', 'c2']) {
      expect(said(id)).toBeNull();
      expect(row(id).querySelector('[data-progress][aria-hidden="true"] svg')).not.toBeNull();
    }
    answer();
    await waitFor(() => expect(said('c2')).toBe(words('reading', { read: 3, total: 8 })));
    expect(row('c2').querySelectorAll('[data-progress]')).toHaveLength(1);
  });

  it('CH-054: progress that cannot be loaded leaves the list working, silent and without a retry', async () => {
    progressStatus = 500;
    // The shell's defaults retry a 500 (without a delay here): only the list's own `retry: false` keeps it at one.
    render(remote(i18n, '/chapters', shellQueryClient()));
    await screen.findByRole('link', { name: 'Kapitola c1' });
    await waitFor(() => expect(asked()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked()).toHaveLength(1);
    for (const id of ['c1', 'c2', 'c3', 'c4']) expect(said(id)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(t('common:reading.notStarted'), { ignore: '[aria-hidden="true"] *' })).toBeNull();
  });

  it.each([
    ['an object without the list', () => json({})],
    ['a page', () => new Response('<h1>Přihlášení k síti</h1>', { headers: { 'content-type': 'text/html' } })],
    ['nothing', () => new Response('')],
  ])('CH-054: a 200 with %s leaves the list working and claims nothing', async (_, answer) => {
    strangeAnswer = answer;
    render(remote(i18n, '/chapters'));
    await screen.findByRole('link', { name: 'Kapitola c1' });
    await waitFor(() => expect(asked()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    for (const id of ['c1', 'c2', 'c3', 'c4']) expect(said(id)).toBeNull();
  });

  it('CH-054: another page asks for its own chapters, and says nothing of them before their answer', async () => {
    total = 22;
    render(remote(i18n, '/chapters'));
    await waitFor(() => expect(said('c3')).toBe(words('read')));
    let answer = () => {};
    hold = new Promise((resolve) => (answer = resolve));
    await act(async () => {
      await goTo('/chapters?page=2');
    });
    await screen.findByRole('link', { name: 'Kapitola c22' });
    await waitFor(() => expect(asked()).toHaveLength(2));
    expect(said('c21')).toBeNull();
    expect(said('c22')).toBeNull();
    answer();
    await waitFor(() => expect(said('c22')).toBe(words('reading', { read: 1, total: 2 })));
    expect(said('c21')).toBe(words('notStarted'));
    expect(asked()[1]!.searchParams.getAll('chapterId')).toEqual(['c21', 'c22']);
  });

  it('CH-054: the same chapters in another order are the same question: no new request', async () => {
    render(remote(i18n, '/chapters'));
    await waitFor(() => expect(said('c3')).toBe(words('read')));
    await act(async () => {
      await goTo('/chapters?sort=updated');
    });
    await waitFor(() => expect(screen.getAllByRole('link', { name: /^Kapitola/ })[0]!.textContent).toBe('Kapitola c4'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked()).toHaveLength(1);
    expect(said('c3')).toBe(words('read'));
  });

  it('CH-054: a chapter on both pages keeps its words while the next answer is on its way', async () => {
    total = 22;
    secondPage = [chapter('c3'), chapter('c22')];
    render(remote(i18n, '/chapters'));
    await waitFor(() => expect(said('c3')).toBe(words('read')));
    let answer = () => {};
    hold = new Promise((resolve) => (answer = resolve));
    await act(async () => {
      await goTo('/chapters?page=2');
    });
    await screen.findByRole('link', { name: 'Kapitola c22' });
    await waitFor(() => expect(asked()).toHaveLength(2));
    expect(said('c3')).toBe(words('read'));
    expect(said('c22')).toBeNull();
    answer();
    await waitFor(() => expect(said('c22')).toBe(words('reading', { read: 1, total: 2 })));
  });

  it('CH-054: no chapters, no request', async () => {
    chapters = [];
    total = 0;
    render(remote(i18n, '/chapters'));
    await screen.findByText(t('chapters:list.empty.student'));
    expect(asked()).toHaveLength(0);
  });
});
