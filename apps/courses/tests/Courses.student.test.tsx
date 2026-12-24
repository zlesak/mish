// @vitest-environment jsdom
// Courses for a student (PV-4; CRS-006, CRS-030), persona bart: "Moje kurzy" asks only for visible courses, the course
// page lists the chapters he may read in the course's order with what he has read, a course he may not see is the
// missing page (404, D7), and no management is offered.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './auth';
import { loadI18n, remote, testQueryClient } from './render';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const notFound = () => json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);

const entry = (chapterId: string, name: string) => ({
  chapterId,
  name,
  state: 'published',
  accessible: true,
  // A student gets no grantingOwnerIds (CRS-038).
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
// What bart has started (newest first); c9 is a chapter of no course here.
const partlyRead = () => [reading('c9', 1, 2), reading('c1', 4, 4), reading('c3', 1, 3)];
let progress: ReturnType<typeof reading>[];
let progressStatus: number;
let listed: unknown[];
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/courses') return json({ total: listed.length, page: 0, elements: listed });
  if (url.pathname === '/api/courses/K') {
    if (courseStatus === 200) return json(course);
    return courseStatus === 404
      ? notFound()
      : json({ type: 'x', title: 'x', status: courseStatus, code: 'X' }, courseStatus);
  }
  if (url.pathname === '/api/chapters/reading-progress' && progressStatus !== 200)
    return json({ type: 'x', title: 'x', status: progressStatus, code: 'X' }, progressStatus);
  if (url.pathname === '/api/chapters/reading-progress')
    return json({ total: progress.length, page: 0, elements: progress });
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
  progress = partlyRead();
  progressStatus = 200;
  listed = [{ ...course, chapters: undefined }];
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});

describe('Moje kurzy of a student (CRS-030)', () => {
  it('asks only for the visible courses, shows them without management', async () => {
    render(remote(i18n, '/courses'));
    expect(await screen.findByRole('heading', { level: 1, name: t('list.mine') })).toBeTruthy();
    const list = await screen.findByRole('list', { name: t('list.mine') });
    expect(within(list).getByRole('link', { name: 'Mozek' }).getAttribute('href')).toBe('/courses/K');
    const asked = requests('/api/courses')[0]!;
    expect(asked.searchParams.get('visible')).toBe('true');
    expect(asked.searchParams.has('mine')).toBe(false);
    expect(screen.queryByRole('link', { name: t('list.create') })).toBeNull();
    expect(screen.queryByRole('button', { name: new RegExp(`^${t('list.filters.scope.all')}$`) })).toBeNull();
    expect(within(list).queryByRole('link', { name: /Upravit/ })).toBeNull();
    expect(within(list).queryByText(t('state.published'))).toBeNull();
    // #663: the description is kept to two lines.
    expect(within(list).getByText('Stavba mozku').closest('p')!.hasAttribute('data-clamp')).toBe(true);
  });

  it('#663: an empty listing offers "Zapsat se kódem" in the empty state itself', async () => {
    listed = [];
    render(remote(i18n, '/courses'));
    const title = await screen.findByRole('heading', { level: 2, name: t('list.empty.studentTitle') });
    const offer = within(title.parentElement!).getByRole('link', { name: t('list.joinByCode') });
    expect(offer.getAttribute('href')).toBe('/courses/join');
  });
});

describe('the course page for a student (CRS-004, CRS-006)', () => {
  it('his chapters in order, what he has read, "Pokračovat" at the first not read through; no marks, no editing', async () => {
    render(remote(i18n, '/courses/K'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Mozek' })).toBeTruthy();
    const list = await screen.findByRole('list', { name: t('page.chapters') });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => within(r).getByRole('link').textContent)).toEqual([
      'Mozeček',
      'Koncový mozek',
      'Mozkové plené',
    ]);
    expect(await within(rows[0]!).findByText(i18n.t('common:reading.read'))).toBeTruthy();
    expect(within(rows[1]!).getByText(i18n.t('common:reading.reading', { read: 1, total: 3 }))).toBeTruthy();
    expect(within(rows[2]!).getByText(i18n.t('common:reading.notStarted'))).toBeTruthy();
    expect(screen.getByText(t('page.progress', { read: 1, total: 3 }))).toBeTruthy();
    const resume = screen.getByRole('link', { name: t('page.continue', { name: 'Koncový mozek' }) });
    expect(resume.getAttribute('href')).toBe('/chapters/c3?course=K');
    expect(within(list).queryByText(t('foreign.outside'))).toBeNull();
    expect(within(list).queryByText(t('foreign.coOwners'))).toBeNull();
    expect(screen.queryByRole('link', { name: t('page.edit') })).toBeNull();
    // One page of progress held every chapter of the course: no more pages read.
    expect(requests('/api/chapters/reading-progress')).toHaveLength(1);
    // #389: no grants are read for a student (a manager's question only; the API would refuse him anyway).
    expect(requests('/api/courses/K/access-grants')).toHaveLength(0);
  });

  it('#663: each state has its own icon beside its text; the chapter the main action leads to is the current step', async () => {
    render(remote(i18n, '/courses/K'));
    const list = await screen.findByRole('list', { name: t('page.chapters') });
    expect(await within(list).findByText(i18n.t('common:reading.read'))).toBeTruthy();
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-state'))).toEqual(['read', 'reading', 'not-started']);
    const icons = [
      i18n.t('common:reading.read'),
      i18n.t('common:reading.reading', { read: 1, total: 3 }),
      i18n.t('common:reading.notStarted'),
    ].map((text) => within(list).getByText(text).querySelector('svg[aria-hidden="true"]')!.innerHTML);
    expect(new Set(icons).size).toBe(3);
    expect(rows.map((r) => r.getAttribute('aria-current'))).toEqual([null, 'step', null]);
  });

  it('#663: progress that cannot be read leaves the page without states and without a current step', async () => {
    progressStatus = 500;
    render(remote(i18n, '/courses/K'));
    const list = await screen.findByRole('list', { name: t('page.chapters') });
    await waitFor(() => expect(requests('/api/chapters/reading-progress')).toHaveLength(1));
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-state'))).toEqual([null, null, null]);
    expect(rows.map((r) => r.getAttribute('aria-current'))).toEqual([null, null, null]);
    expect(within(list).queryByText(i18n.t('common:reading.notStarted'))).toBeNull();
    expect(screen.getByRole('link', { name: t('page.start', { name: 'Mozeček' }) })).toBeTruthy();
  });

  it('#434: every chapter read through, the link reads the course again from its first chapter, not "Pokračovat"', async () => {
    progress = [reading('c4', 2, 2), reading('c3', 3, 3), reading('c9', 1, 2), reading('c1', 4, 4)];
    render(remote(i18n, '/courses/K'));
    expect(await screen.findByText(t('page.progress', { read: 3, total: 3 }))).toBeTruthy();
    const again = screen.getByRole('link', { name: t('page.readAgain', { name: 'Mozeček' }) });
    expect(again.getAttribute('href')).toBe('/chapters/c1?course=K');
    expect(screen.queryByRole('link', { name: new RegExp(`^${t('page.continue', { name: '' })}`) })).toBeNull();
    expect(screen.queryByRole('link', { name: new RegExp(`^${t('page.start', { name: '' })}`) })).toBeNull();
    expect(document.querySelector('[aria-current="step"]')).toBeNull();
  });

  it('nothing of the course started (only a chapter of another course), "Začít" at the first chapter', async () => {
    progress = [reading('c9', 1, 2)];
    render(remote(i18n, '/courses/K'));
    const list = await screen.findByRole('list', { name: t('page.chapters') });
    expect(await within(list).findAllByText(i18n.t('common:reading.notStarted'))).toHaveLength(3);
    const start = screen.getByRole('link', { name: t('page.start', { name: 'Mozeček' }) });
    expect(start.getAttribute('href')).toBe('/chapters/c1?course=K');
    expect(screen.queryByRole('link', { name: new RegExp(`^${t('page.continue', { name: '' })}`) })).toBeNull();
  });

  it('a course he may not see is the missing page (404, D7)', async () => {
    courseStatus = 404;
    render(remote(i18n, '/courses/K'));
    expect(await screen.findByText(t('page.missing'))).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: t('page.errorTitle') })).toBeTruthy();
  });

  it.each([404, 403])('#756 %s, opened directly: the focus is on the heading', async (status) => {
    courseStatus = status;
    render(remote(i18n, '/courses/K'));
    const heading = await screen.findByRole('heading', { level: 1, name: t('page.errorTitle') });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    // The shared look of errors: the sentence, then the ways out.
    expect(screen.getByText(t('page.missing')).closest('[data-error-view]')).not.toBeNull();
  });

  it('#756: a read on window focus does not take the focus from what the person focused', async () => {
    courseStatus = 404;
    const client = testQueryClient();
    render(remote(i18n, '/courses/K', client));
    const heading = await screen.findByRole('heading', { level: 1, name: t('page.errorTitle') });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const link = screen.getByRole('link', { name: t('page.backToList') });
    link.focus();
    await act(async () => {
      await client.refetchQueries();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const after = screen.getByRole('link', { name: t('page.backToList') });
    expect(document.activeElement).not.toBe(screen.getByRole('heading', { level: 1 }));
    expect([after, document.body]).toContain(document.activeElement);
  });
});

describe('a course that failed to load', () => {
  it('#716: is titled as not loaded, not as if it were gone', async () => {
    courseStatus = 500;
    render(remote(i18n, '/courses/K'));
    expect(await screen.findByRole('heading', { level: 1, name: t('page.failedTitle') })).toBeTruthy();
    expect(screen.queryByText(t('page.errorTitle'))).toBeNull();
  });
});

describe('#638: a read in the background that fails keeps the loaded course', () => {
  const readAgain = async (status: number) => {
    const client = testQueryClient();
    render(remote(i18n, '/courses/K', client));
    await screen.findByRole('heading', { level: 1, name: 'Mozek' });
    courseStatus = status;
    await act(async () => {
      await client.refetchQueries();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  };

  it('503: the page stays', async () => {
    await readAgain(503);
    expect(screen.getByRole('heading', { level: 1, name: 'Mozek' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: t('page.errorTitle') })).toBeNull();
  });

  it.each([403, 404])('%s: the course is not there any more', async (status) => {
    await readAgain(status);
    expect(await screen.findByText(t('page.missing'))).toBeTruthy();
  });
});

describe('#638: a course once said to be gone stays gone until a read succeeds', () => {
  const open = async () => {
    const client = testQueryClient();
    render(remote(i18n, '/courses/K', client));
    await screen.findByRole('heading', { level: 1, name: 'Mozek' });
    const read = () =>
      act(async () => {
        await client.refetchQueries();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    const answer = async (status: number) => {
      courseStatus = status;
      await read();
    };
    return { answer, read };
  };

  it.each([403, 404])(
    '%s, then an outage: nothing of it comes back; a later successful read shows it',
    async (status) => {
      const { answer, read } = await open();
      await answer(status);
      expect(screen.queryByRole('heading', { level: 1, name: 'Mozek' })).toBeNull();
      await answer(503);
      await read();
      expect(screen.queryByRole('heading', { level: 1, name: 'Mozek' })).toBeNull();
      await answer(200);
      expect(screen.queryByRole('heading', { level: 1, name: 'Mozek' })).toBeTruthy();
    },
  );
});
