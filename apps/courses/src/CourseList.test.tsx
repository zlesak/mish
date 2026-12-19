// @vitest-environment jsdom
// #449: the course listing has the shared filter bar of the other listings (as the chapters' #91): search by name,
// Zobrazit Moje kurzy / Všechny kurzy for a teacher (remembered on the device), Stav for staff in "Filtry", sorting,
// chips with "Zrušit vše", the result count, paging by links; the state lives in the URL. A student: search and
// sort only over "Moje kurzy" (visible=true, CRS-030). An admin: all courses, Stav, no scope.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './test/auth';
import { currentLocation, loadI18n, remote } from './test/render';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const course = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  description: null,
  state: 'published',
  version: 1,
  ownerIds: ['alice-sub'],
  creatorId: 'alice-sub',
  creatorName: 'Alice Učitelová',
  chapterIds: ['c1'],
  created: '2026-12-01T10:00:00Z',
  updated: '2026-12-02T10:00:00Z',
  ...over,
});

/** What the next GET /api/courses answers. */
let answer: (url: URL) => { total: number; elements: unknown[] };
/** While set, GET /api/courses waits for it (a refetch in flight). */
let gate: Promise<void> | null = null;
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/courses') {
    if (gate) await gate;
    const { total, elements } = answer(url);
    return json({ total, page: Number(url.searchParams.get('page') ?? 0), elements });
  }
  return json({ type: 'about:blank', title: 'nf', status: 404, code: 'NOT_FOUND' }, 404);
});
const requested = () =>
  fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app')).findLast((u) => u.pathname === '/api/courses')!
    .searchParams;

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`courses:${key}`, values);
const scopeButton = (key: 'mine' | 'all') =>
  screen.getByRole('button', { name: new RegExp(`^${t(`list.filters.scope.${key}`)}$`) });
const chipRemove = (label: string) => screen.getByRole('button', { name: t('list.filters.remove', { label }) });
const panelButton = () => screen.queryByRole('button', { name: new RegExp(t('list.filters.panel')) });

beforeAll(async () => {
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  answer = () => ({ total: 2, elements: [course('K', 'Mozek'), course('L', 'Lebka', { state: 'draft' })] });
});
afterEach(() => {
  gate = null;
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

describe('the course listing of a teacher (#449)', () => {
  beforeAll(async () => {
    await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'Alice Učitelová')).restore();
  });

  it('opens on Moje kurzy (mine=true) by name with the count, the range and the filter bar; no old scope links', async () => {
    render(remote(i18n, '/courses'));
    const list = await screen.findByRole('list', { name: t('list.title') });
    expect(
      within(list)
        .getAllByRole('heading', { level: 2 })
        .map((h) => h.textContent),
    ).toEqual(['Mozek', 'Lebka']);
    expect(screen.getByRole('heading', { level: 1, name: t('list.title') })).toBeTruthy();
    expect(screen.getByRole('search', { name: t('list.filters.label') })).toBeTruthy();
    expect(screen.getByText(t('list.count', { count: 2 }))).toBeTruthy();
    expect(screen.getByText(t('list.range', { from: 1, to: 2, total: 2 }))).toBeTruthy();
    const asked = requested();
    expect([asked.get('mine'), asked.get('visible'), asked.get('sortBy'), asked.get('sortDir')]).toEqual([
      'true',
      null,
      'name',
      'asc',
    ]);
    expect([asked.get('page'), asked.get('size')]).toEqual(['0', '20']);
    expect(scopeButton('mine').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('navigation', { name: /kurzy/i })).toBeNull();
    expect(screen.getByRole('link', { name: t('list.create') }).getAttribute('href')).toBe('/courses/new');
  });

  it('Všechny kurzy: no mine, the URL says scope=all, a chip brings Moje kurzy back; the choice is remembered', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses'));
    await screen.findByRole('list', { name: t('list.title') });
    await user.click(scopeButton('all'));
    await waitFor(() => expect(currentLocation()).toBe('/courses?scope=all'));
    await waitFor(() => expect(requested().has('mine')).toBe(false));
    expect(localStorage.getItem('mish.courses.scope')).toBe('all');
    await user.click(chipRemove(t('list.filters.scope.all')));
    await waitFor(() => expect(requested().get('mine')).toBe('true'));
    expect(currentLocation()).toBe('/courses');
    expect(localStorage.getItem('mish.courses.scope')).toBe('mine');
  });

  it('a remembered Všechny kurzy applies to a listing opened without a scope (replacing the entry); the URL wins', async () => {
    localStorage.setItem('mish.courses.scope', 'all');
    render(remote(i18n, '/courses'));
    await waitFor(() => expect(currentLocation()).toBe('/courses?scope=all'));
    await waitFor(() => expect(requested().has('mine')).toBe(false));
    cleanup();
    fetchSpy.mockClear();
    render(remote(i18n, '/courses?scope=mine'));
    await screen.findByRole('list', { name: t('list.title') });
    expect(requested().get('mine')).toBe('true');
    expect(currentLocation()).toBe('/courses?scope=mine');
  });

  it('a shared link opens the same listing: search, Stav, sort and page go to the request, one chip each', async () => {
    answer = () => ({ total: 45, elements: [course('K', 'Mozek')] });
    render(remote(i18n, '/courses?scope=all&q=mozek&state=draft&sort=updated&page=2'));
    await screen.findByRole('list', { name: t('list.title') });
    const asked = requested();
    expect([
      asked.get('searchText'),
      asked.get('state'),
      asked.get('sortBy'),
      asked.get('sortDir'),
      asked.get('page'),
      asked.has('mine'),
    ]).toEqual(['mozek', 'draft', 'updated', 'desc', '1', false]);
    expect(chipRemove(t('list.filters.chip.search', { text: 'mozek' }))).toBeTruthy();
    expect(chipRemove(t('list.filters.chip.draft'))).toBeTruthy();
    expect(screen.getByText(t('list.range', { from: 21, to: 40, total: 45 }))).toBeTruthy();
    // Paging by links that keep the filters (as the chapters).
    const pages = screen.getByRole('navigation', { name: t('list.pagination.label') });
    expect(
      within(pages)
        .getByRole('link', { name: t('list.pagination.page', { page: 3 }) })
        .getAttribute('href'),
    ).toBe('?scope=all&q=mozek&state=draft&sort=updated&page=3');
  });

  it('typing in the search box asks once per pause, from page 1, and shows a chip', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses?page=2'));
    await screen.findByRole('list', { name: t('list.title') });
    await user.type(screen.getByRole('searchbox', { name: t('list.filters.search') }), 'mozek');
    await waitFor(() => expect(requested().get('searchText')).toBe('mozek'));
    expect(requested().get('page')).toBe('0');
    expect(currentLocation()).toBe('/courses?q=mozek');
    const searches = fetchSpy.mock.calls.filter(([u]) => String(u).includes('searchText=')).length;
    expect(searches).toBe(1);
    expect(chipRemove(t('list.filters.chip.search', { text: 'mozek' }))).toBeTruthy();
  });

  it('Stav in "Filtry" (loaded with the panel), a sort choice, and "Zrušit vše" clears everything back to Moje kurzy', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses?scope=all&q=mozek'));
    await screen.findByRole('list', { name: t('list.title') });
    expect(screen.queryByRole('combobox', { name: t('list.filters.state.label') })).toBeNull();
    await user.click(panelButton()!);
    const state = await screen.findByRole('combobox', { name: t('list.filters.state.label') }, { timeout: 10_000 });
    await user.click(state);
    await user.click(await screen.findByRole('option', { name: t('state.published') }));
    await waitFor(() => expect(requested().get('state')).toBe('published'));
    await user.selectOptions(
      screen.getByRole('combobox', { name: t('list.filters.sort.label') }),
      t('list.filters.sort.created'),
    );
    await waitFor(() => expect([requested().get('sortBy'), requested().get('sortDir')]).toEqual(['created', 'desc']));
    await user.click(screen.getByRole('button', { name: t('list.filters.clearAll') }));
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
    const asked = requested();
    expect([asked.get('mine'), asked.has('state'), asked.has('searchText'), asked.get('sortBy')]).toEqual([
      'true',
      false,
      false,
      'name',
    ]);
  });

  it('no course at all: the empty state offers founding one; a filter that finds nothing offers clearing it', async () => {
    const user = userEvent.setup();
    answer = () => ({ total: 0, elements: [] });
    render(remote(i18n, '/courses'));
    expect(await screen.findByText(t('list.empty.teacherTitle'))).toBeTruthy();
    expect(screen.getAllByRole('link', { name: t('list.create') }).length).toBe(2);
    expect(screen.getByText(t('list.count', { count: 0 }))).toBeTruthy();
    cleanup();
    render(remote(i18n, '/courses?q=nic'));
    expect(await screen.findByText(t('list.noMatch.title'))).toBeTruthy();
    expect(screen.queryByText(t('list.empty.teacherTitle'))).toBeNull();
    const clear = screen.getAllByRole('button', { name: t('list.filters.clearAll') });
    await user.click(clear.at(-1)!);
    await waitFor(() => expect(currentLocation()).toBe('/courses'));
  });

  it('Stav alone that finds nothing is the filtered empty state, not "no course yet"', async () => {
    answer = () => ({ total: 0, elements: [] });
    render(remote(i18n, '/courses?state=draft'));
    expect(await screen.findByText(t('list.noMatch.title'))).toBeTruthy();
    expect(screen.queryByText(t('list.empty.teacherTitle'))).toBeNull();
    expect(requested().get('state')).toBe('draft');
  });

  it('#391: a search over 200 characters is cut at a whole word and the page says so in a status region', async () => {
    const long = `${'a'.repeat(150)} ${'b'.repeat(49)} ccc`;
    render(remote(i18n, `/courses?${new URLSearchParams({ q: long }).toString()}`));
    await screen.findByRole('list', { name: t('list.title') });
    expect(requested().get('searchText')).toBe(`${'a'.repeat(150)} ${'b'.repeat(49)}`);
    const notice = screen.getByText(i18n.t('common:searchNotice.shortened', { max: 200 }));
    expect(notice.closest('[role="status"]')).toBeTruthy();
    cleanup();
    render(remote(i18n, '/courses?q=mozek'));
    await screen.findByRole('list', { name: t('list.title') });
    expect(screen.queryByText(i18n.t('common:searchNotice.shortened', { max: 200 }))).toBeNull();
  });

  it('the rows say aria-busy while a changed filter is being fetched (the previous rows stay)', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses'));
    const list = await screen.findByRole('list', { name: t('list.title') });
    expect(list.getAttribute('aria-busy')).toBe('false');
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    await user.selectOptions(
      screen.getByRole('combobox', { name: t('list.filters.sort.label') }),
      t('list.filters.sort.updated'),
    );
    await waitFor(() =>
      expect(screen.getByRole('list', { name: t('list.title') }).getAttribute('aria-busy')).toBe('true'),
    );
    gate = null;
    release();
    await waitFor(() =>
      expect(screen.getByRole('list', { name: t('list.title') }).getAttribute('aria-busy')).toBe('false'),
    );
  });

  it('a page past the end (an old link) says so and links to the last page with the same filters', async () => {
    answer = () => ({ total: 25, elements: [] });
    render(remote(i18n, '/courses?q=k&page=9'));
    expect(await screen.findByText(t('list.pastEnd.title'))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('list.pastEnd.link', { page: 2 }) }).getAttribute('href')).toBe(
      '/courses?q=k&page=2',
    );
  });

  // #457: the group pages are part of the module Kurzy: Skupiny and Zapsat se kódem sit next to "Nový kurz".
  it('Nový kurz, Skupiny → /courses/groups and Zapsat se kódem → /courses/join next to the title (#457)', async () => {
    render(remote(i18n, '/courses'));
    await screen.findByRole('list', { name: t('list.title') });
    expect(screen.getByRole('link', { name: t('list.groups') }).getAttribute('href')).toBe('/courses/groups');
    expect(screen.getByRole('link', { name: t('list.joinByCode') }).getAttribute('href')).toBe('/courses/join');
  });
});
