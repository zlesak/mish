// @vitest-environment jsdom
// NAV-009, CRS-004, CRS-006 (PV-4): "Další kapitola" at the end of a chapter read in a course. The course comes from
// `?course=`, this tab's memory of it, or the chapter's one visible course; the next chapter is the next one in the course's
// order that the reader may open; at the end "Zpět na kurz". The reader runs over a fake API (persona bart, student).
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router';
import ChaptersApp from '../../src/App';
import { currentLocation, events, loadI18n, NotFound, Page, remote, RequireRole, testQueryClient } from '../render';
import { courseStep } from '../../src/reader/NextInCourse';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const notFound = () => json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);

// One reading step (no headings, no models): the chapter's end is on screen at once.
const paragraph = (id: string, text: string): unknown => ({ id, type: 'paragraph', data: { text } });
const heading = (id: string, text: string): unknown => ({ id, type: 'header', data: { text, level: 1 } });
const chapterOf = (id: string, name: string, blocks = [paragraph(`p-${id}`, `Text kapitoly ${name}.`)]) => ({
  id,
  name,
  version: 1,
  state: 'published',
  ownerId: 'alice-sub',
  modelIds: [],
  content: { blocks },
});
const chapters: Record<string, ReturnType<typeof chapterOf>> = {
  c1: chapterOf('c1', 'Mozeček'),
  c2: chapterOf('c2', 'Mozkový kmen'),
  c3: chapterOf('c3', 'Koncový mozek'),
  // Two reading steps: with saved progress at s2 the reader resumes there (a redirect that rewrites the query).
  c4: chapterOf('c4', 'Dvě podkapitoly', [
    heading('s1', 'První'),
    paragraph('a', 'A'),
    heading('s2', 'Druhá'),
    paragraph('b', 'B'),
  ]),
};
const entry = (chapterId: string, accessible = true) => ({
  chapterId,
  name: chapters[chapterId]!.name,
  state: 'published' as const,
  accessible,
});
const course = (id: string, name: string, list: ReturnType<typeof entry>[]) => ({
  id,
  name,
  state: 'published',
  ownerIds: ['alice-sub'],
  version: 1,
  chapterIds: list.map((c) => c.chapterId),
  chapters: list,
});

let courses: Record<string, ReturnType<typeof course>>;
/** Courses whose detail fails for a while (500): a passing outage, not a missing course. */
let failing: Set<string>;
let progressAt: string | null;
/** #389: chapters bart may no longer read (D7: 404, the same answer as for a chapter that does not exist). */
let unreadable: Set<string>;
/** #389: a course read waits for this before it is answered (a slow network). */
let courseGate: Promise<void> | null;
/** What `listCourses?chapterId=` answers (the chapter's visible courses). */
let visibleCourses: ReturnType<typeof course>[];
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  const path = url.pathname;
  if (path === '/api/courses') return json({ total: visibleCourses.length, page: 0, elements: visibleCourses });
  const courseMatch = /^\/api\/courses\/([^/]+)$/.exec(path);
  if (courseMatch && courseGate) await courseGate;
  if (courseMatch && failing.has(courseMatch[1]!))
    return json({ type: 'about:blank', title: 'Boom', status: 500, code: 'INTERNAL' }, 500);
  if (courseMatch) return courses[courseMatch[1]!] ? json(courses[courseMatch[1]!]) : notFound();
  if (path === '/api/quizzes') return json({ elements: [], total: 0, page: 0 });
  const progressMatch = /^\/api\/chapters\/([^/]+)\/reading-progress$/.exec(path);
  if (progressMatch)
    return json({
      chapterId: progressMatch[1],
      lastSubchapterId: progressAt,
      readSubchapterIds: [],
      lastVisited: null,
    });
  const chapterMatch = /^\/api\/chapters\/([^/]+)$/.exec(path);
  if (chapterMatch && chapters[chapterMatch[1]!] && !unreadable.has(chapterMatch[1]!))
    return json(chapters[chapterMatch[1]!]);
  return notFound();
});
const requests = (pathname: string) =>
  fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app')).filter((u) => u.pathname === pathname);

class NoIntersections {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`chapters:${key}`, values);
const courseNav = (name: string) => screen.findByRole('navigation', { name: t('reader.course.label', { name }) });

beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('IntersectionObserver', NoIntersections);
}, 60_000);
beforeEach(() => {
  sessionStorage.clear();
  // K: c1, c2 (bart may not read it: the server leaves it out of his course, CRS-006), c3.
  courses = { K: course('K', 'Mozek', [entry('c1'), entry('c3')]) };
  visibleCourses = [courses['K']!];
  failing = new Set();
  unreadable = new Set();
  courseGate = null;
  progressAt = null;
});
const memory = () => JSON.parse(sessionStorage.getItem('mish.course-context') ?? '{}') as Record<string, string>;
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});

describe('courseStep (NAV-009)', () => {
  it('the next chapter in course order, skipping the ones the reader may not open; null when not in the course', () => {
    const k = { chapters: [entry('c1'), entry('c2', false), entry('c3')] };
    expect(courseStep(k, 'c1')).toEqual({ position: 1, total: 2, next: entry('c3') });
    expect(courseStep(k, 'c3')).toEqual({ position: 2, total: 2, next: null });
    expect(courseStep(k, 'c2')).toBeNull();
    expect(courseStep({ chapters: [] }, 'c1')).toBeNull();
  });
});

describe('Další kapitola in the reader (NAV-009)', () => {
  it('?course=K: offers the next chapter bart may open, in the course order, with the course in its link', async () => {
    render(remote(i18n, '/chapters/c1?course=K'));
    const nav = await courseNav('Mozek');
    const next = await screen.findByRole('link', { name: t('reader.course.next', { name: 'Koncový mozek' }) });
    expect(next.getAttribute('href')).toBe('/chapters/c3?course=K');
    expect(nav.textContent).toContain(t('reader.course.position', { position: 1, total: 2 }));
    expect(screen.queryByRole('link', { name: /Mozkový kmen/ })).toBeNull();
    // The course was named: it is not looked up by the chapter.
    expect(requests('/api/courses')).toHaveLength(0);
  });

  it('CRS-006: a chapter the course marks as not accessible is skipped, never offered', async () => {
    courses['K'] = course('K', 'Mozek', [entry('c1'), entry('c2', false), entry('c3')]);
    render(remote(i18n, '/chapters/c1?course=K'));
    const next = await screen.findByRole('link', { name: t('reader.course.next', { name: 'Koncový mozek' }) });
    expect(next.getAttribute('href')).toBe('/chapters/c3?course=K');
    expect(screen.queryByRole('link', { name: t('reader.course.next', { name: 'Mozkový kmen' }) })).toBeNull();
  });

  it('the last chapter of the course: "Zpět na kurz" instead, to the course page', async () => {
    render(remote(i18n, '/chapters/c3?course=K'));
    const back = await screen.findByRole('link', { name: t('reader.course.back') });
    expect(back.getAttribute('href')).toBe('/courses/K');
    expect(screen.getByText(t('reader.course.end'))).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Další kapitola/ })).toBeNull();
  });

  it('following "Další kapitola" opens the next chapter in the same course', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1?course=K'));
    await user.click(await screen.findByRole('link', { name: t('reader.course.next', { name: 'Koncový mozek' }) }));
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c3?course=K'));
    expect(await screen.findByRole('link', { name: t('reader.course.back') })).toBeTruthy();
  });

  it('without ?course=: the one visible course of the chapter (listCourses?chapterId=&visible=true)', async () => {
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByRole('link', { name: t('reader.course.next', { name: 'Koncový mozek' }) })).toBeTruthy();
    const asked = requests('/api/courses');
    expect(asked).toHaveLength(1);
    expect(asked[0]!.searchParams.get('chapterId')).toBe('c1');
    expect(asked[0]!.searchParams.get('visible')).toBe('true');
  });

  it('without ?course= and with two visible courses, nothing is offered (no guessing)', async () => {
    courses['H'] = course('H', 'Hlava', [entry('c3'), entry('c1')]);
    visibleCourses = [courses['K']!, courses['H']!];
    render(remote(i18n, '/chapters/c1'));
    await screen.findByRole('heading', { level: 1, name: 'Mozeček' });
    await waitFor(() => expect(requests('/api/courses')).toHaveLength(1));
    expect(requests('/api/courses/K')).toHaveLength(0);
    expect(screen.queryByRole('navigation', { name: /^Kurz / })).toBeNull();
  });

  it('the course read in is remembered for the tab: the chapter opened again without ?course= stays in it', async () => {
    courses['H'] = course('H', 'Hlava', [entry('c1'), entry('c2')]);
    visibleCourses = [courses['K']!, courses['H']!];
    render(remote(i18n, '/chapters/c1?course=H'));
    expect(await screen.findByRole('link', { name: t('reader.course.next', { name: 'Mozkový kmen' }) })).toBeTruthy();
    cleanup();
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByRole('link', { name: t('reader.course.next', { name: 'Mozkový kmen' }) })).toBeTruthy();
    expect(requests('/api/courses')).toHaveLength(0);
  });

  it('a named course that is gone (404) falls back to the one visible course', async () => {
    render(remote(i18n, '/chapters/c1?course=SMAZANY'));
    expect(await screen.findByRole('link', { name: t('reader.course.next', { name: 'Koncový mozek' }) })).toBeTruthy();
    expect(requests('/api/courses')).toHaveLength(1);
  });

  it('?course= wins over the tab’s memory of another course: the URL names the course read in', async () => {
    courses['H'] = course('H', 'Hlava', [entry('c1'), entry('c2')]);
    visibleCourses = [courses['K']!, courses['H']!];
    sessionStorage.setItem('mish.course-context', JSON.stringify({ c1: 'K' }));
    render(remote(i18n, '/chapters/c1?course=H'));
    const next = await screen.findByRole('link', { name: t('reader.course.next', { name: 'Mozkový kmen' }) });
    expect(next.getAttribute('href')).toBe('/chapters/c2?course=H');
    expect(requests('/api/courses/K')).toHaveLength(0);
    // And the tab now remembers the URL's course.
    await waitFor(() => expect(memory()['c1']).toBe('H'));
  });

  it('resuming a chapter at its saved subchapter keeps ?course= (no memory, two visible courses: only the URL tells)', async () => {
    courses['H'] = course('H', 'Hlava', [entry('c4'), entry('c2')]);
    courses['K'] = course('K', 'Mozek', [entry('c4'), entry('c3')]);
    visibleCourses = [courses['K']!, courses['H']!];
    progressAt = 's2';
    render(remote(i18n, '/chapters/c4?course=H'));
    const next = await screen.findByRole('link', { name: t('reader.course.next', { name: 'Mozkový kmen' }) });
    expect(next.getAttribute('href')).toBe('/chapters/c2?course=H');
    const at = new URL(currentLocation(), 'https://app');
    expect(at.searchParams.get('subchapter')).toBe('s2');
    expect(at.searchParams.get('course')).toBe('H');
  });

  it('a remembered course that is gone (404) is forgotten; a passing failure (500) keeps it', async () => {
    sessionStorage.setItem('mish.course-context', JSON.stringify({ c1: 'SMAZANY', c3: 'K' }));
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByRole('link', { name: t('reader.course.next', { name: 'Koncový mozek' }) })).toBeTruthy();
    await waitFor(() => expect(memory()).toEqual({ c3: 'K' }));
    cleanup();
    fetchSpy.mockClear();
    failing.add('K');
    visibleCourses = [];
    render(remote(i18n, '/chapters/c3'));
    await screen.findByRole('heading', { level: 1, name: 'Koncový mozek' });
    await waitFor(() => expect(requests('/api/courses/K')).toHaveLength(1));
    await waitFor(() => expect(requests('/api/courses')).toHaveLength(1));
    expect(memory()['c3']).toBe('K');
  });

  it('a chapter in no visible course: nothing, and the chapter reads as before', async () => {
    visibleCourses = [];
    render(remote(i18n, '/chapters/c2'));
    await screen.findByRole('heading', { level: 1, name: 'Mozkový kmen' });
    await waitFor(() => expect(requests('/api/courses')).toHaveLength(1));
    expect(screen.queryByRole('navigation', { name: /^Kurz / })).toBeNull();
  });
});

describe('#389 a stale "Další kapitola": the course changed while the chapter was open (NAV-009, CRS-027)', () => {
  const nextLink = (name: string) => screen.findByRole('link', { name: t('reader.course.next', { name }) });

  it('the next chapter was removed from the course: the course is read again and the click opens the next readable one', async () => {
    const user = userEvent.setup();
    courses['K'] = course('K', 'Mozek', [entry('c1'), entry('c2'), entry('c3')]);
    render(remote(i18n, '/chapters/c1?course=K'));
    const stale = await nextLink('Mozkový kmen');
    expect(stale.getAttribute('href')).toBe('/chapters/c2?course=K');
    // A teacher takes c2 out of the course: bart loses it (CRS-027), the link on screen is stale.
    courses['K'] = course('K', 'Mozek', [entry('c1'), entry('c3')]);
    unreadable.add('c2');
    const before = requests('/api/courses/K').length;
    await user.click(stale);
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c3?course=K'));
    expect(requests('/api/courses/K').length).toBeGreaterThan(before);
    expect(requests('/api/chapters/c2')).toHaveLength(0);
    expect(await screen.findByRole('heading', { level: 1, name: 'Koncový mozek' })).toBeTruthy();
    expect(screen.queryByText(t('reader.error.title'))).toBeNull();
    expect(memory()['c3']).toBe('K');
  });

  it('nothing readable is left after this chapter: the click goes to the course page, not to an error', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1?course=K'));
    const stale = await nextLink('Koncový mozek');
    courses['K'] = course('K', 'Mozek', [entry('c1')]);
    unreadable.add('c3');
    await user.click(stale);
    await waitFor(() => expect(currentLocation()).toBe('/courses/K'));
    expect(requests('/api/chapters/c3')).toHaveLength(0);
  });

  it('#638: the course is gone (404): its old copy is not offered in the next chapter', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1?course=K'));
    const stale = await nextLink('Koncový mozek');
    delete courses['K'];
    visibleCourses = [];
    await user.click(stale);
    expect(await screen.findByRole('heading', { level: 1, name: 'Koncový mozek' })).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole('navigation', { name: t('reader.course.label', { name: 'Mozek' }) })).toBeNull(),
    );
  });

  it('a slow course read: the link is busy meanwhile; when the reader went elsewhere, nothing moves them afterwards', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1?course=K'));
    const next = await nextLink('Koncový mozek');
    let release!: () => void;
    courseGate = new Promise((resolve) => (release = resolve));
    await user.click(next);
    await waitFor(() => expect(next.getAttribute('aria-busy')).toBe('true'));
    expect(currentLocation()).toBe('/chapters/c1?course=K');
    // While the course is being read, the reader opens the course page from the course's name.
    await user.click(within(await courseNav('Mozek')).getByRole('link', { name: 'Mozek' }));
    await waitFor(() => expect(currentLocation()).toBe('/courses/K'));
    release();
    courseGate = null;
    await waitFor(() => expect(requests('/api/courses/K').length).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(currentLocation()).toBe('/courses/K');
  });

  it('a slow course read: a move that keeps the reader on screen (same page, new history entry) is not undone', async () => {
    const user = userEvent.setup();
    // The chaptersapp in a router with a link outside it (as the shell's), to the same chapter with a fragment.
    const Here = () => {
      const location = useLocation();
      return <output data-here={`${location.pathname}${location.search}${location.hash}`} />;
    };
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={testQueryClient()}>
          <MemoryRouter initialEntries={['/chapters/c1?course=K']}>
            <Routes>
              <Route
                path="/chapters/*"
                element={
                  <ChaptersApp
                    basePath="/chapters"
                    Page={Page}
                    NotFound={NotFound}
                    RequireRole={RequireRole}
                    events={events}
                  />
                }
              />
            </Routes>
            <Link to="/chapters/c1?course=K#chapter-text">Kotva</Link>
            <Here />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const here = () => document.querySelector('[data-here]')?.getAttribute('data-here');
    const next = await nextLink('Koncový mozek');
    let release!: () => void;
    courseGate = new Promise((resolve) => (release = resolve));
    await user.click(next);
    await waitFor(() => expect(next.getAttribute('aria-busy')).toBe('true'));
    await user.click(screen.getByRole('link', { name: 'Kotva' }));
    await waitFor(() => expect(here()).toBe('/chapters/c1?course=K#chapter-text'));
    release();
    courseGate = null;
    // Still the same link (the reader stayed mounted): ready again, and the reader is where they went.
    await waitFor(() => expect(next.getAttribute('aria-busy')).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(here()).toBe('/chapters/c1?course=K#chapter-text');
  });

  it('Ctrl/Cmd-click is left to the browser: no in-app move, no course read', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1?course=K'));
    const next = await nextLink('Koncový mozek');
    const before = requests('/api/courses/K').length;
    for (const key of ['Control', 'Meta']) {
      await user.keyboard(`{${key}>}`);
      await user.click(next);
      await user.keyboard(`{/${key}}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(currentLocation()).toBe('/chapters/c1?course=K');
    expect(requests('/api/courses/K')).toHaveLength(before);
    expect(memory()['c3']).toBe('K');
  });

  it('the course cannot be read again (outage): the link is followed as it was', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters/c1?course=K'));
    const link = await nextLink('Koncový mozek');
    failing.add('K');
    await user.click(link);
    await waitFor(() => expect(currentLocation()).toBe('/chapters/c3?course=K'));
  });
});
