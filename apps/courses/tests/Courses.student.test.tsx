// @vitest-environment jsdom
// Courses for a student (PV-4; CRS-006, CRS-030), persona bart: "Moje kurzy" asks only for visible courses, the course
// page lists the chapters he may read in the course's order with what he has read, a course he may not see is the
// missing page (404, D7), and no management is offered.
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { onlineManager } from '@tanstack/react-query';
import { getGetCourseQueryKey } from '@mish/api-client/courses';
import { COURSE_PROGRESS_KEY } from '@mish/course-context';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './auth';
import { goTo, loadI18n, remote, testQueryClient } from './render';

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
let shown: typeof course;
/** Another course, sharing a chapter with the first. */
const second = { ...course, id: 'L', name: 'Mícha', chapters: [entry('c3', 'Koncový mozek'), entry('c5', 'Mícha')] };
// What bart has started (newest first); c9 is a chapter of no course here.
const partlyRead = () => [reading('c9', 1, 2), reading('c1', 4, 4), reading('c3', 1, 3)];
let progress: ReturnType<typeof reading>[];
let progressStatus: number;
let listed: unknown[];
/** The status of one request for progress, by the ids it asks for; may make it wait. */
let progressPart: (ids: string[]) => number | Promise<number>;
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/courses') return json({ total: listed.length, page: 0, elements: listed });
  if (url.pathname === '/api/courses/L') return json(second);
  if (url.pathname === '/api/courses/K') {
    if (courseStatus === 200) return json(shown);
    return courseStatus === 404
      ? notFound()
      : json({ type: 'x', title: 'x', status: courseStatus, code: 'X' }, courseStatus);
  }
  if (url.pathname === '/api/chapters/reading-progress') {
    // As the API: the chapters started, newest first, only the asked ones when ids are given, by pages (size 10).
    const ids = url.searchParams.getAll('chapterId');
    const status = await progressPart(ids);
    if (status !== 200) return json({ type: 'x', title: 'x', status, code: 'X' }, status);
    const rows = ids.length ? progress.filter((e) => ids.includes(e.chapter.id)) : progress;
    const page = Number(url.searchParams.get('page') ?? 0);
    const size = Number(url.searchParams.get('size') ?? 10);
    return json({ total: rows.length, page, elements: rows.slice(page * size, (page + 1) * size) });
  }
  return notFound();
});
const requests = (pathname: string) =>
  fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app')).filter((u) => u.pathname === pathname);

let i18n: I18n;
/** A link that says where the reader is in the course: only with the progress known. */
const claim = /^(Začít|Pokračovat|Číst znovu)/;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`courses:${key}`, values);

beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  courseStatus = 200;
  shown = course;
  progressPart = () => progressStatus;
  progress = partlyRead();
  progressStatus = 200;
  listed = [{ ...course, chapters: undefined }];
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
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
    expect(within(title.parentElement!).getByRole('button', { name: t('list.joinByCode') })).toBeTruthy();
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
    // #802: the page does not know where the reader is, so the link claims neither a start nor a continuation.
    const open = await screen.findByRole('link', { name: t('page.open', { name: 'Mozeček' }) });
    expect(open.getAttribute('href')).toBe('/chapters/c1?course=K');
    expect(screen.queryByRole('link', { name: claim })).toBeNull();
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
    expect(
      await screen.findByText(`${i18n.t('common:unavailable.text')} ${i18n.t('common:unavailable.code')}`),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
  });

  it.each([404, 403])('#756 %s, opened directly: the focus is on the heading', async (status) => {
    courseStatus = status;
    render(remote(i18n, '/courses/K'));
    const heading = await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    // The shared look of errors: the sentence, then the ways out.
    expect(
      screen
        .getByText(`${i18n.t('common:unavailable.text')} ${i18n.t('common:unavailable.code')}`)
        .closest('[data-error-view]'),
    ).not.toBeNull();
  });

  it('#756: a read on window focus does not take the focus from what the person focused', async () => {
    courseStatus = 404;
    const client = testQueryClient();
    render(remote(i18n, '/courses/K', client));
    const heading = await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') });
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
    expect(screen.queryByText(i18n.t('common:unavailable.title'))).toBeNull();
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
    expect(screen.queryByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeNull();
  });

  it.each([403, 404])('%s: the course is not there any more', async (status) => {
    await readAgain(status);
    expect(
      await screen.findByText(`${i18n.t('common:unavailable.text')} ${i18n.t('common:unavailable.code')}`),
    ).toBeTruthy();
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

describe("the progress of exactly the course's chapters (#768)", () => {
  const asked = () => requests('/api/chapters/reading-progress').map((u) => u.searchParams.getAll('chapterId'));
  const ids = Array.from({ length: 100 }, (_, i) => `k${i}`);
  // The most chapters a course may have (CRS-031).
  const full = () => ({ ...course, chapterIds: ids, chapters: ids.map((id) => entry(id, `Kapitola ${id}`)) });
  const others = () => Array.from({ length: 120 }, (_, i) => reading(`x${i}`, 1, 2));

  it('a chapter read before 100 others were started is still read, and "Pokračovat" goes past it', async () => {
    progress = [...others(), reading('c1', 4, 4)];
    const client = testQueryClient();
    render(remote(i18n, '/courses/K', client));
    expect(await screen.findByText(t('page.progress', { read: 1, total: 3 }))).toBeTruthy();
    const resume = screen.getByRole('link', { name: t('page.continue', { name: 'Koncový mozek' }) });
    expect(resume.getAttribute('href')).toBe('/chapters/c3?course=K');
    expect(asked()).toEqual([['c1', 'c3', 'c4']]);
    // Back from the reader (#389): it marks the course's progress stale, and what was just read shows.
    progress = [reading('c3', 3, 3), reading('c1', 4, 4)];
    await act(() => client.invalidateQueries({ queryKey: [COURSE_PROGRESS_KEY] }));
    expect(await screen.findByText(t('page.progress', { read: 2, total: 3 }))).toBeTruthy();
  });

  it('a course of 100 chapters asks in five parts of 20, together all of them once, never more than before', async () => {
    shown = full();
    progress = [...others(), ...ids.slice(0, 99).map((id) => reading(id, 2, 2))];
    render(remote(i18n, '/courses/K'));
    expect(await screen.findByText(t('page.progress', { read: 99, total: 100 }))).toBeTruthy();
    expect(asked().map((part) => part.length)).toEqual([20, 20, 20, 20, 20]);
    expect(asked().flat()).toEqual(ids);
    expect(requests('/api/chapters/reading-progress').every((u) => u.searchParams.get('size') === '20')).toBe(true);
    expect(screen.getByRole('link', { name: t('page.continue', { name: 'Kapitola k99' }) })).toBeTruthy();
  });

  it('only chapters the reader may read are asked for', async () => {
    shown = { ...course, chapters: [...course.chapters, { ...entry('c2', 'Skrytá'), accessible: false }] };
    render(remote(i18n, '/courses/K'));
    expect(await screen.findByText(t('page.progress', { read: 1, total: 3 }))).toBeTruthy();
    expect(asked()).toEqual([['c1', 'c3', 'c4']]);
  });

  it.each([
    ['fails', () => 500],
    ['is still on its way', () => new Promise<number>(() => {})],
  ])('while one part %s, no chapter says anything and nothing is counted', async (_, second) => {
    shown = full();
    progress = ids.map((id) => reading(id, 2, 2));
    progressPart = (part) => (part.includes('k20') ? second() : 200);
    render(remote(i18n, '/courses/K'));
    const list = await screen.findByRole('list', { name: t('page.chapters') });
    await waitFor(() => expect(asked()).toHaveLength(5));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(
      within(list)
        .getAllByRole('listitem')
        .filter((r) => r.hasAttribute('data-state')),
    ).toEqual([]);
    expect(within(list).queryByText(i18n.t('common:reading.notStarted'))).toBeNull();
    expect(screen.queryByText(new RegExp(t('page.progress', { read: 100, total: 100 })))).toBeNull();
    expect(screen.queryByRole('link', { name: new RegExp(`^${t('page.continue', { name: '' })}`) })).toBeNull();
    expect(document.querySelector('[aria-current="step"]')).toBeNull();
  });
});

describe('the main link while the progress is not known (#802)', () => {
  const mainLink = () => screen.queryByRole('link', { name: new RegExp(`(${claim.source}|^Otevřít: )`) });
  const held = () => {
    let answer: (status: number) => void = () => {};
    const status = new Promise<number>((resolve) => (answer = resolve));
    progressPart = () => status;
    return (value = 200) => answer(value);
  };

  it('while it loads there is no link, only its place; then the link is where the reader goes on', async () => {
    const answer = held();
    render(remote(i18n, '/courses/K'));
    await screen.findByRole('list', { name: t('page.chapters') });
    expect(mainLink()).toBeNull();
    const places = [...document.querySelectorAll('p > [data-place][aria-hidden="true"]')];
    // The longest texts the link may show, and the count; drawn by CSS, so they are no text of the page.
    expect(places.map((place) => place.getAttribute('data-place'))).toEqual([
      t('page.progress', { read: 3, total: 3 }),
      t('page.continue', { name: 'Koncový mozek' }),
      t('page.readAgain', { name: 'Mozeček' }),
    ]);
    answer();
    expect(await screen.findByRole('link', { name: t('page.continue', { name: 'Koncový mozek' }) })).toBeTruthy();
  });

  it('the neutral link keeps the focus through another reading, and its text then says where to go on', async () => {
    progressStatus = 500;
    const client = testQueryClient();
    render(remote(i18n, '/courses/K', client));
    const link = await screen.findByRole('link', { name: t('page.open', { name: 'Mozeček' }) });
    link.focus();
    const answer = held();
    // The reading is left on its way: act() must not wait for it.
    await act(async () => {
      void client.invalidateQueries({ queryKey: [COURSE_PROGRESS_KEY] });
    });
    await waitFor(() => expect(requests('/api/chapters/reading-progress')).toHaveLength(2));
    // Asked again: still the same link, not an empty place under the keyboard.
    expect(document.activeElement).toBe(link);
    expect(link.textContent).toBe(t('page.open', { name: 'Mozeček' }));
    answer();
    await waitFor(() => expect(link.textContent).toBe(t('page.continue', { name: 'Koncový mozek' })));
    expect(document.activeElement).toBe(link);
  });

  it('a chapter added to the course is not shown as not started from the older answer', async () => {
    const client = testQueryClient();
    render(remote(i18n, '/courses/K', client));
    const link = await screen.findByRole('link', { name: t('page.continue', { name: 'Koncový mozek' }) });
    link.focus();
    const answer = held();
    shown = { ...course, chapters: [...course.chapters, entry('c5', 'Mícha')] };
    progress = [reading('c5', 2, 2), ...partlyRead()];
    await act(async () => {
      void client.invalidateQueries();
    });
    const list = await screen.findByRole('list', { name: t('page.chapters') });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(4));
    expect(within(list).queryByText(i18n.t('common:reading.notStarted'))).toBeNull();
    expect(
      within(list)
        .getAllByRole('listitem')
        .filter((r) => r.hasAttribute('data-state')),
    ).toEqual([]);
    // The link stays as it was until the new answer: no detour through the first chapter.
    expect(link.textContent).toBe(t('page.continue', { name: 'Koncový mozek' }));
    expect(link.getAttribute('href')).toBe('/chapters/c3?course=K');
    expect(document.activeElement).toBe(link);
    answer();
    expect(await within(list).findAllByText(i18n.t('common:reading.read'))).toHaveLength(2);
    expect(link.textContent).toBe(t('page.continue', { name: 'Koncový mozek' }));
  });

  it.each([
    ['its chapter is not in the course any more', ['c1', 'c4'], [], 200],
    ['the student cannot open its chapter any more', ['c1', 'c3', 'c4'], ['c3'], 200],
    ['the new answer is a failure', ['c1', 'c3'], [], 500],
  ])('the link kept through a change of the course gives way when %s', async (_, ids, closed, status) => {
    const client = testQueryClient();
    render(remote(i18n, '/courses/K', client));
    const link = await screen.findByRole('link', { name: t('page.continue', { name: 'Koncový mozek' }) });
    const answer = held();
    const kept = course.chapters.filter((c) => ids.includes(c.chapterId));
    shown = { ...course, chapters: kept.map((c) => ({ ...c, accessible: !closed.some((id) => id === c.chapterId) })) };
    await act(async () => {
      void client.invalidateQueries();
    });
    if (status === 500) {
      await waitFor(() => expect(requests('/api/chapters/reading-progress')).toHaveLength(2));
      expect(link.textContent).toBe(t('page.continue', { name: 'Koncový mozek' }));
      answer(status);
    }
    await waitFor(() => expect(link.textContent).toBe(t('page.open', { name: 'Mozeček' })));
    expect(link.getAttribute('href')).toBe('/chapters/c1?course=K');
  });

  it('after a failure, a further change of the course does not bring back the link from before it', async () => {
    const client = testQueryClient();
    render(remote(i18n, '/courses/K', client));
    const link = await screen.findByRole('link', { name: t('page.continue', { name: 'Koncový mozek' }) });
    progressStatus = 500;
    shown = { ...course, chapters: course.chapters.slice(0, 2) };
    await act(async () => {
      void client.invalidateQueries();
    });
    await waitFor(() => expect(link.textContent).toBe(t('page.open', { name: 'Mozeček' })));
    held();
    // A set of chapters never asked about before.
    shown = { ...course, chapters: [...course.chapters, entry('c5', 'Mícha')] };
    await act(async () => {
      void client.invalidateQueries({ queryKey: getGetCourseQueryKey('K') });
    });
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(4));
    expect(link.textContent).toBe(t('page.open', { name: 'Mozeček' }));
  });

  it('offline with a cached course: the neutral link, which stays while the progress is read again online', async () => {
    const client = testQueryClient();
    client.setQueryData(getGetCourseQueryKey('K'), course);
    onlineManager.setOnline(false);
    render(remote(i18n, '/courses/K', client));
    const link = await screen.findByRole('link', { name: t('page.open', { name: 'Mozeček' }) });
    expect(link.getAttribute('href')).toBe('/chapters/c1?course=K');
    expect(requests('/api/chapters/reading-progress')).toHaveLength(0);
    link.focus();
    const answer = held();
    await act(async () => onlineManager.setOnline(true));
    await waitFor(() => expect(requests('/api/chapters/reading-progress')).toHaveLength(1));
    expect(document.activeElement).toBe(link);
    answer();
    await waitFor(() => expect(link.textContent).toBe(t('page.continue', { name: 'Koncový mozek' })));
    expect(document.activeElement).toBe(link);
  });

  it('another course opened in place waits for its own first answer: no link, none of the previous one', async () => {
    const client = testQueryClient();
    client.setQueryData(getGetCourseQueryKey('L'), second);
    render(remote(i18n, '/courses/K', client));
    await screen.findByRole('link', { name: t('page.continue', { name: 'Koncový mozek' }) });
    const answer = held();
    await act(() => goTo('/courses/L'));
    expect(screen.getByRole('heading', { level: 1, name: 'Mícha' })).toBeTruthy();
    expect(mainLink()).toBeNull();
    answer();
    expect(await screen.findByRole('link', { name: t('page.continue', { name: 'Koncový mozek' }) })).toBeTruthy();
  });

  // Read once with nothing started, left for the reader, whose write marked that answer old (#389); then back.
  const readBeforeTheWrite = async () => {
    progress = [];
    const client = testQueryClient();
    const first = render(remote(i18n, '/courses/K', client));
    await screen.findByRole('link', { name: t('page.start', { name: 'Mozeček' }) });
    first.unmount();
    await client.invalidateQueries({ queryKey: [COURSE_PROGRESS_KEY] });
    return client;
  };

  it('an answer "nothing started" from before a write claims no "Začít" while it is read again', async () => {
    const client = await readBeforeTheWrite();
    const answer = held();
    progress = partlyRead();
    render(remote(i18n, '/courses/K', client));
    const link = screen.getByRole('link', { name: t('page.open', { name: 'Mozeček' }) });
    expect(screen.queryByRole('link', { name: claim })).toBeNull();
    // Its text grows: the room for the longest one is held.
    expect(document.querySelectorAll('p > a ~ [data-place]')).toHaveLength(2);
    answer();
    await waitFor(() => expect(link.textContent).toBe(t('page.continue', { name: 'Koncový mozek' })));
  });

  it('that answer read again and still empty says "Začít"; read again in vain, it does not', async () => {
    const client = await readBeforeTheWrite();
    const answer = held();
    const second = render(remote(i18n, '/courses/K', client));
    const link = screen.getByRole('link', { name: t('page.open', { name: 'Mozeček' }) });
    answer();
    await waitFor(() => expect(link.textContent).toBe(t('page.start', { name: 'Mozeček' })));
    second.unmount();
    progressPart = () => 500;
    await client.invalidateQueries({ queryKey: [COURSE_PROGRESS_KEY] });
    render(remote(i18n, '/courses/K', client));
    await waitFor(() => expect(requests('/api/chapters/reading-progress')).toHaveLength(3));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole('link', { name: t('page.open', { name: 'Mozeček' }) })).toBeTruthy();
    expect(screen.queryByRole('link', { name: claim })).toBeNull();
  });

  it('the room for the longest text is kept only where the page had to wait for the answer', async () => {
    const client = testQueryClient();
    const places = () => document.querySelectorAll('p > a ~ [data-place]');
    const first = render(remote(i18n, '/courses/K', client));
    await screen.findByRole('link', { name: claim });
    // Waited: the room stays, nothing under the link moves when the answer comes.
    expect(places()).toHaveLength(2);
    first.unmount();
    // Back from the reader: the answer is there at once, the link takes only its own room.
    render(remote(i18n, '/courses/K', client));
    await screen.findByRole('link', { name: claim });
    expect(places()).toHaveLength(0);
  });
});
