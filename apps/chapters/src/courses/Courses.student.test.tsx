// @vitest-environment jsdom
// Courses for a student (PV-4; CRS-006, CRS-030), persona bart: "Moje kurzy" asks only for visible courses, the course
// page lists the chapters he may read in the course's order with what he has read, a course he may not see is the
// missing page (404, D7), and no management is offered.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const notFound = () => json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);

const entry = (chapterId: string, name: string) => ({
  chapterId,
  name,
  state: 'published',
  accessible: true,
  ownedByCourseOwner: chapterId !== 'c3',
});
// What the server gives bart: c2 is not readable for him, so it is not there at all (CRS-006).
const course = {
  id: 'K',
  name: 'Mozek',
  description: 'Stavba mozku',
  state: 'published',
  version: 2,
  ownerIds: ['alice-sub'],
  chapterIds: ['c1', 'c3', 'c4'],
  chapters: [entry('c1', 'Mozeček'), entry('c3', 'Koncový mozek'), entry('c4', 'Mozkové plené')],
};
const reading = (chapterId: string, read: number, total: number) => ({
  chapter: { id: chapterId, name: chapterId },
  progress: {
    chapterId,
    lastSubchapterId: 's1',
    readSubchapterIds: Array.from({ length: read }, (_, i) => `s${i}`),
    lastVisited: '2026-12-10T10:00:00Z',
  },
  subchapterCount: total,
});
let courseStatus: number;
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/courses')
    return json({ total: 1, page: 0, elements: [{ ...course, chapters: undefined }] });
  if (url.pathname === '/api/courses/K') return courseStatus === 200 ? json(course) : notFound();
  if (url.pathname === '/api/chapters/reading-progress')
    return json({
      total: 3,
      page: 0,
      elements: [reading('c9', 1, 2), reading('c1', 4, 4), reading('c3', 1, 3)],
    });
  return notFound();
});
const requests = (pathname: string) =>
  fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app')).filter((u) => u.pathname === pathname);

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`courses:${key}`, values);

beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  courseStatus = 200;
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});

describe('Moje kurzy of a student (CRS-030)', () => {
  it('asks only for the visible courses, shows them without management', async () => {
    render(remote(i18n, '/chapters/courses'));
    expect(await screen.findByRole('heading', { level: 1, name: t('list.mine') })).toBeTruthy();
    const list = await screen.findByRole('list', { name: t('list.mine') });
    expect(within(list).getByRole('link', { name: 'Mozek' }).getAttribute('href')).toBe('/chapters/courses/K');
    const asked = requests('/api/courses')[0]!;
    expect(asked.searchParams.get('visible')).toBe('true');
    expect(asked.searchParams.has('mine')).toBe(false);
    expect(screen.queryByRole('link', { name: t('list.create') })).toBeNull();
    expect(screen.queryByRole('link', { name: t('list.scope.all') })).toBeNull();
    expect(within(list).queryByRole('link', { name: /Upravit/ })).toBeNull();
    expect(within(list).queryByText(t('state.published'))).toBeNull();
  });
});

describe('the course page for a student (CRS-004, CRS-006)', () => {
  it('his chapters in order, what he has read, "Pokračovat" at the first not read through; no marks, no editing', async () => {
    render(remote(i18n, '/chapters/courses/K'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Mozek' })).toBeTruthy();
    const list = await screen.findByRole('list', { name: t('page.chapters') });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => within(r).getByRole('link').textContent)).toEqual([
      'Mozeček',
      'Koncový mozek',
      'Mozkové plené',
    ]);
    expect(await within(rows[0]!).findByText(t('page.read'))).toBeTruthy();
    expect(within(rows[1]!).getByText(t('page.reading', { read: 1, total: 3 }))).toBeTruthy();
    expect(within(rows[2]!).getByText(t('page.notStarted'))).toBeTruthy();
    expect(screen.getByText(t('page.progress', { read: 1, total: 3 }))).toBeTruthy();
    const resume = screen.getByRole('link', { name: t('page.continue', { name: 'Koncový mozek' }) });
    expect(resume.getAttribute('href')).toBe('/chapters/c3?course=K');
    expect(within(list).queryByText(t('foreign.badge'))).toBeNull();
    expect(screen.queryByRole('link', { name: t('page.edit') })).toBeNull();
    // One page of progress held every chapter of the course: no more pages read.
    expect(requests('/api/chapters/reading-progress')).toHaveLength(1);
    // #389: no grants are read for a student (a manager's question only; the API would refuse him anyway).
    expect(requests('/api/courses/K/access-grants')).toHaveLength(0);
  });

  it('a course he may not see is the missing page (404, D7)', async () => {
    courseStatus = 404;
    render(remote(i18n, '/chapters/courses/K'));
    expect(await screen.findByText(t('page.missing'))).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: t('page.errorTitle') })).toBeTruthy();
  });
});
