// @vitest-environment jsdom
// #449: the course listing of a student (bart): "Moje kurzy" (visible=true, CRS-030) with search and sort only; a
// teacher's ?scope or ?state from a shared link is never sent. The teacher's listing: CourseList.test.tsx.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './auth';
import { loadI18n, remote } from './render';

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
let answer: (url: URL) => { total: number; elements: unknown[] } | null;
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/courses') {
    const body = answer(url);
    return json(body && { ...body, page: Number(url.searchParams.get('page') ?? 0) });
  }
  return json({ type: 'about:blank', title: 'nf', status: 404, code: 'NOT_FOUND' }, 404);
});
const requested = () =>
  fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app')).findLast((u) => u.pathname === '/api/courses')!
    .searchParams;

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`courses:${key}`, values);
const panelButton = () => screen.queryByRole('button', { name: new RegExp(t('list.filters.panel')) });

beforeAll(async () => {
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  answer = () => ({ total: 2, elements: [course('K', 'Mozek'), course('L', 'Lebka', { state: 'draft' })] });
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

describe('the course listing of a student (#449, CRS-030)', () => {
  beforeAll(async () => {
    await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  });
  beforeEach(() => {
    answer = () => ({ total: 1, elements: [course('K', 'Mozek')] });
  });

  it('Moje kurzy with search and sort only: no Zobrazit, no Filtry, no state in the request or a chip', async () => {
    const user = userEvent.setup();
    localStorage.setItem('mish.courses.scope', 'all');
    render(remote(i18n, '/courses?state=draft&scope=all'));
    const list = await screen.findByRole('list', { name: t('list.mine') });
    expect(screen.getByRole('heading', { level: 1, name: t('list.mine') })).toBeTruthy();
    expect(within(list).queryByText(t('state.published'))).toBeNull();
    const asked = requested();
    expect([asked.get('visible'), asked.has('mine'), asked.has('state')]).toEqual(['true', false, false]);
    expect(screen.queryByRole('button', { name: new RegExp(`^${t('list.filters.scope.all')}$`) })).toBeNull();
    expect(panelButton()).toBeNull();
    expect(
      screen.queryByRole('button', { name: t('list.filters.remove', { label: t('list.filters.chip.draft') }) }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: t('list.filters.clearAll') })).toBeNull();
    await user.selectOptions(
      screen.getByRole('combobox', { name: t('list.filters.sort.label') }),
      t('list.filters.sort.updated'),
    );
    await waitFor(() => expect(requested().get('sortBy')).toBe('updated'));
    expect(requested().get('visible')).toBe('true');
    await user.type(screen.getByRole('searchbox', { name: t('list.filters.search') }), 'moz');
    await waitFor(() => expect(requested().get('searchText')).toBe('moz'));
    expect([requested().get('visible'), requested().has('state')]).toEqual(['true', false]);
  });

  it('no course: the student empty state; a search that finds nothing: the filtered one (a draft chip is not a filter)', async () => {
    answer = () => ({ total: 0, elements: [] });
    render(remote(i18n, '/courses?state=draft'));
    expect(await screen.findByText(t('list.empty.studentTitle'))).toBeTruthy();
    cleanup();
    render(remote(i18n, '/courses?q=nic'));
    expect(await screen.findByText(t('list.noMatch.title'))).toBeTruthy();
  });

  it('an answer without a body of its own shows the empty list', async () => {
    answer = () => null;
    render(remote(i18n, '/courses'));
    expect(await screen.findByText(t('list.empty.studentTitle'))).toBeTruthy();
  });

  // #457 (R62): a student joins a group here; no management link (it would lead to the 403 page).
  it('a "Zapsat se kódem" button, and no Skupiny link (#457)', async () => {
    render(remote(i18n, '/courses'));
    await screen.findByRole('list', { name: t('list.mine') });
    expect(screen.getByRole('button', { name: t('list.joinByCode') })).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('list.groups') })).toBeNull();
  });
});
