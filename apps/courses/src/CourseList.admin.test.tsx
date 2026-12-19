// @vitest-environment jsdom
// #449: the course listing of an admin (carol): all courses, Stav in "Filtry", no Zobrazit, no Nový kurz (D2).
// The teacher's listing: CourseList.test.tsx.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './test/auth';
import { loadI18n, remote } from './test/render';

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
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/courses') {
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
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

describe('the course listing of an admin (#449)', () => {
  beforeAll(async () => {
    await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'carol')).restore();
  });

  it('all courses with Stav, no Zobrazit, no Nový kurz; a ?scope from a link is ignored', async () => {
    render(remote(i18n, '/courses?scope=mine&state=draft'));
    const list = await screen.findByRole('list', { name: t('list.title') });
    expect(within(list).getByText(t('state.draft'))).toBeTruthy();
    const asked = requested();
    expect([asked.has('mine'), asked.has('visible'), asked.get('state')]).toEqual([false, false, 'draft']);
    expect(screen.queryByRole('button', { name: new RegExp(`^${t('list.filters.scope.all')}$`) })).toBeNull();
    expect(
      screen.queryByRole('button', { name: t('list.filters.remove', { label: t('list.filters.scope.mine') }) }),
    ).toBeNull();
    expect(chipRemove(t('list.filters.chip.draft'))).toBeTruthy();
    expect(panelButton()).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('list.create') })).toBeNull();
    expect(localStorage.getItem('mish.courses.scope')).toBeNull();
  });

  // #457, Q14 B: an admin manages (reads) every group; every role may join a group with a code (#234).
  it('Skupiny → /courses/groups and Zapsat se kódem → /courses/join (#457)', async () => {
    render(remote(i18n, '/courses'));
    await screen.findByRole('list', { name: t('list.title') });
    expect(screen.getByRole('link', { name: t('list.groups') }).getAttribute('href')).toBe('/courses/groups');
    expect(screen.getByRole('link', { name: t('list.joinByCode') }).getAttribute('href')).toBe('/courses/join');
  });
});
