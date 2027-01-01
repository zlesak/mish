// @vitest-environment jsdom
import { act, cleanup, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import {
  getGetChapterQueryKey,
  getGetChapterReadingProgressQueryKey,
  getListChapterReadingProgressQueryKey,
} from '@mish/api-client/chapters';
import { browserRemote, currentLocation, followFragment, loadI18n, remote, testQueryClient } from '../render';
import type { SceneViewProps } from '../../src/reader/SceneView';
import { PAST_END_MARGIN, SETTLE_LIMIT_MS } from '../../src/reader/useReadingProgress';
import { COURSE_PROGRESS_KEY } from '@mish/course-context';

// The reader (#48, #50, R25, R39) over a fake API. The 3D viewer is replaced by a stand-in with the same props: it
// shows which model is active, reports the areas of the model and records highlightArea calls (the viewer's own
// behaviour is tested in @mish/3d-viewer).
const highlighted = vi.fn();
const whole = vi.fn();
const refocused = vi.fn();
/** The reader's own choice in the viewer's area list (`null` = cleared). */
let chooseInViewer: (color: string | null) => void;
vi.mock('../../src/reader/SceneView', () => ({
  default: function SceneStub({ models, activeModelId, viewerRef, onAreas, onAreaSelect }: SceneViewProps) {
    const available = models.some((m) => m.id === activeModelId);
    // Like the viewer: every selection is reported, and another model drops it (#476).
    const selected = useRef(false);
    const select = (color: string | null) => {
      selected.current = color !== null;
      onAreaSelect?.(color === null ? null : { textureId: 'mask', color });
    };
    useEffect(() => {
      chooseInViewer = select;
    });
    useLayoutEffect(() => {
      if (selected.current) select(null);
    }, [activeModelId]);
    useImperativeHandle(viewerRef, () => ({
      highlightArea: (...args: [string, string, string]) => (highlighted(...args), select(args[2]), true),
      showWholeModel: () => (whole(), select(null)),
      focusSelectedArea: () => (refocused(), Promise.resolve(true)),
    }));
    useEffect(
      () =>
        onAreas(
          activeModelId,
          available
            ? [
                { textureId: 'mask', color: '#ff0000', label: 'Velký chocholík' },
                { textureId: 'mask', color: '#00ff00', label: 'Krček' },
              ]
            : [],
        ),
      [activeModelId, available, onAreas],
    );
    // Focusable like the real scene (the canvas is a keyboard target): the reader's Tab order can be checked (#392).
    return (
      <p data-testid="scene" tabIndex={0}>
        {available ? `model ${activeModelId}` : 'Model teď není dostupný'}
      </p>
    );
  },
}));

const h1 = (id: string, text: string) => ({ id, type: 'header', data: { text, level: 1 } });
const h2 = (id: string, text: string) => ({ id, type: 'header', data: { text, level: 2 } });
const p = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const area = (text: string) =>
  `<mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-area-id="a-choch">${text}</mark>`;

const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  version: 3,
  state: 'published',
  mainModelId: 'femur',
  modelIds: ['femur', 'tibia'],
  subchapterModels: [{ headingBlockId: 's3', modelId: 'tibia' }],
  content: {
    blocks: [
      h1('s1', 'Hlavice a krček'),
      p('p1', `Kulovitá hlavice. Na přechodu leží ${area('velký <b>cho</b>cholík')}.`),
      h2('s1a', 'Krček'),
      p('p1a', 'Krček nese hlavici.'),
      h1('s2', 'Tělo kosti'),
      p('p2', 'Tělo je prohnuté.'),
      h1('s3', 'Distální konec'),
      p('p3', 'Malý CHOCHOLIK tu není, jen hrboly.'),
    ],
  },
};

const IMAGE_OK = '665f1c2ab4a3e21f9c0d1e7a';
const IMAGE_GONE = '665f1c2ab4a3e21f9c0d1e7b';

// Reading progress (#88): what the server answers to GET, and every PUT the reader sent.
interface ProgressState {
  lastSubchapterId: string | null;
  readSubchapterIds: string[];
}
let stored: ProgressState = { lastSubchapterId: null, readSubchapterIds: [] };
let puts: { subchapterId: string; read: boolean }[] = [];
// PUTs count only while a test is open: the flush on unmount in afterEach must not leak into the next test.
let live = false;
let progressStatus = 200;
/** #389: a PUT of the progress waits for this before it is answered (a slow write). */
let putGate: Promise<void> | null = null;
let chapterContent: unknown = chapter.content;
/** Fields of the chapter answer a test replaces (#392: a chapter without models). */
let chapterExtra: Record<string, unknown> = {};
let models: {
  id: string;
  name: string;
  model: { id: string };
  otherTextures?: { id: string; areas: { areaId: string; color: string; name: string }[] }[];
  origin?: { author: string | null; source: string | null; license: string | null };
}[];
let chapterStatus = 200;
let batchStatus = 200;
/** The models of the chapter wait for this: the scene is on its way. */
let batchGate: Promise<void> | null = null;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/models/batch' && batchGate) await batchGate;
  if (url.pathname === '/api/models/batch')
    return batchStatus === 200
      ? json(models.filter((m) => url.searchParams.getAll('ids').includes(m.id)))
      : json({ type: 'about:blank', title: 'Down', status: batchStatus, code: 'SERVICE_UNAVAILABLE' }, batchStatus);
  // "Ověřte si znalosti" (M3-10) asks for the quizzes of the chapter: none here, so no section (QuizSection.test.tsx).
  if (url.pathname === '/api/quizzes') return json({ elements: [], total: 0, page: 0, size: 20 });
  // R58: a stored image (only IMAGE_OK exists here); getChapterImage needs the token, the reader shows a blob: URL.
  if (url.pathname === `/api/chapters/images/${IMAGE_OK}`)
    return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { 'Content-Type': 'image/png' } });
  if (url.pathname === '/api/chapters/c1/reading-progress') {
    if (progressStatus !== 200)
      return json(
        { type: 'about:blank', title: 'Down', status: progressStatus, code: 'SERVICE_UNAVAILABLE' },
        progressStatus,
      );
    if (init?.method === 'PUT' && putGate) await putGate;
    if (init?.method === 'PUT' && live) {
      const body = JSON.parse(String(init.body)) as { subchapterId: string; read: boolean };
      puts.push(body);
      stored = {
        lastSubchapterId: body.subchapterId,
        readSubchapterIds: body.read
          ? [...new Set([...stored.readSubchapterIds, body.subchapterId])]
          : stored.readSubchapterIds,
      };
    }
    return json({ chapterId: 'c1', ...stored, lastVisited: stored.lastSubchapterId ? new Date().toISOString() : null });
  }
  if (url.pathname === '/api/chapters/c1')
    return chapterStatus === 200
      ? json({ ...chapter, content: chapterContent, ...chapterExtra })
      : json({ type: 'about:blank', title: 'Not found', status: chapterStatus, code: 'NOT_FOUND' }, chapterStatus);
  return json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`chapters:${key}`, options);

// IntersectionObserver stand-in (jsdom has none): `reachEnd(i)` reports the end marker of step i as seen.
const observers: {
  callback: IntersectionObserverCallback;
  targets: Set<Element>;
  options?: IntersectionObserverInit;
}[] = [];
let clockSkew = 0;
class FakeIntersectionObserver {
  readonly record = {
    callback: undefined as unknown as IntersectionObserverCallback,
    targets: new Set<Element>(),
    options: undefined as IntersectionObserverInit | undefined,
  };
  constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
    this.record.callback = callback;
    this.record.options = options;
    observers.push(this.record);
  }
  observe(target: Element) {
    this.record.targets.add(target);
  }
  disconnect() {
    this.record.targets.clear();
  }
  unobserve(target: Element) {
    this.record.targets.delete(target);
  }
  takeRecords() {
    return [];
  }
}
/** #249: the observer of the progress bar (and the model) reports whether it is on screen. */
function seen(element: Element, isIntersecting: boolean) {
  const hit = observers.filter((o) => o.targets.has(element));
  expect(hit, 'an observer on the element').not.toHaveLength(0);
  act(() => {
    for (const o of hit)
      o.callback([{ isIntersecting, target: element } as IntersectionObserverEntry], {} as IntersectionObserver);
  });
}
function reachEnd(step: number) {
  const hit = observers.filter(
    (o) =>
      o.options?.rootMargin !== PAST_END_MARGIN &&
      [...o.targets].some((el) => el.getAttribute('data-step-end') === String(step)),
  );
  expect(hit, `an observer on the end of step ${step}`).not.toHaveLength(0);
  act(() => {
    for (const o of hit)
      o.callback(
        [...o.targets].map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry),
        {} as IntersectionObserver,
      );
  });
}

/**
 * #392: the observer of a jump past the end of step `step` (the viewport stretched upwards): `past` = the marker's top
 * is at or above the bottom of the screen, otherwise it is below the screen.
 */
function pastEnd(step: number, past: boolean) {
  const hit = observers.filter(
    (o) =>
      o.options?.rootMargin === PAST_END_MARGIN &&
      [...o.targets].some((el) => el.getAttribute('data-step-end') === String(step)),
  );
  expect(hit, `a past-the-end observer on step ${step}`).not.toHaveLength(0);
  act(() => {
    for (const o of hit)
      o.callback(
        [...o.targets].map((target) => ({ isIntersecting: past, target }) as IntersectionObserverEntry),
        {} as IntersectionObserver,
      );
  });
}
const watchesEnd = (step: number) =>
  observers.some((o) => [...o.targets].some((el) => el.getAttribute('data-step-end') === String(step)));

/** The picture of block `alt` comes near the screen: the observer on its reserved place reports it. */
function comeNear(...names: string[]) {
  const hit = observers.filter((o) => [...o.targets].some((el) => names.includes(el.getAttribute('aria-label') ?? '')));
  act(() => {
    for (const o of hit)
      o.callback(
        [...o.targets]
          .filter((el) => names.includes(el.getAttribute('aria-label') ?? ''))
          .map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry),
        {} as IntersectionObserver,
      );
  });
}

// CSS Custom Highlight API stand-in (jsdom has none): what the reader paints, by highlight name.
const painted = new Map<string, Range[]>();

beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  // The reader is a lazy chunk; loaded here once, so the tests' waits measure the reader, not the module import.
  await import('../../src/reader/ChapterReader');
  vi.stubGlobal(
    'Highlight',
    class {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    },
  );
  vi.stubGlobal('CSS', {
    highlights: {
      set: (name: string, highlight: { ranges: Range[] }) => painted.set(name, highlight.ranges),
      delete: (name: string) => painted.delete(name),
    },
  });
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
  // The write throttle (10 s) reads Date.now: a test moves `clockSkew` instead of waiting.
  const realNow = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockSkew);
  // The tests click and type at once; frames run immediately.
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0));
});
afterEach(() => {
  live = false;
  cleanup();
  clockSkew = 0;
  progressStatus = 200;
  putGate = null;
  batchGate = null;
  chapterContent = chapter.content;
  chapterExtra = {};
  stored = { lastSubchapterId: null, readSubchapterIds: [] };
  puts = [];
  observers.length = 0;
  fetchSpy.mockClear();
  highlighted.mockClear();
  whole.mockClear();
  refocused.mockClear();
  chapterStatus = 200;
  batchStatus = 200;
  painted.clear();
});

function open(path = '/chapters/c1', queryClient = testQueryClient()) {
  live = true;
  models = [
    {
      id: 'femur',
      name: 'Stehenní kost',
      model: { id: 'f1' },
      otherTextures: [{ id: 'mask', areas: [{ areaId: 'a-choch', color: '#ff0000', name: 'Velký chocholík' }] }],
    },
    { id: 'tibia', name: 'Holenní kost', model: { id: 'f2' } },
  ];
  render(remote(i18n, path, queryClient));
}

const shownText = () =>
  screen.getByRole('region', { name: /^Text:/ }).querySelector<HTMLElement>('section:not([hidden])')!;
const progress = () => screen.getByRole('navigation', { name: /Podkapitoly: / });

// The first render is cold code (hundreds of ms on a fast machine, seconds on a 2-core CI runner): done once here
// (own hook timeout 60 s), so the first test's timeout measures the page.
beforeAll(async () => {
  // Waits here may take seconds on a cold CI runner; the warm-up asserts nothing about speed.
  const previous = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: 30_000 });
  try {
    open();
    await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
    await screen.findByText('model femur');
    cleanup();
    fetchSpy.mockClear();
    highlighted.mockClear();
    painted.clear();
  } finally {
    configure({ asyncUtilTimeout: previous });
  }
}, 60_000);

describe('reading a chapter', () => {
  it('h1 is the chapter name; the first subchapter, its model, one request for the models (R25)', async () => {
    open();
    expect(await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeTruthy();
    expect(within(shownText()).getByRole('heading', { level: 2 }).textContent).toBe('Hlavice a krček');
    expect(await screen.findByText('model femur')).toBeTruthy();
    const batch = fetchSpy.mock.calls
      .map(([u]) => new URL(String(u), 'https://app'))
      .filter((u) => u.pathname === '/api/models/batch');
    expect(batch).toHaveLength(1);
    expect(batch[0]!.searchParams.getAll('ids')).toEqual(['femur', 'tibia']);
    // Subchapters are the level-1 headings; the level-2 heading is not a step.
    expect(within(progress()).getAllByRole('button')).toHaveLength(3);
  });

  it('MOD-052: the origin of the shown model is a quiet line with its name; a model without one has none', async () => {
    let release!: () => void;
    batchGate = new Promise<void>((done) => (release = done));
    open();
    models = models.map((m) =>
      m.id === 'femur'
        ? { ...m, origin: { author: 'Jan Novák', source: 'https://example.org/femur', license: 'CC BY 4.0' } }
        : m,
    );
    release();
    await screen.findByText('model femur');
    const link = await screen.findByRole('link', { name: 'https://example.org/femur' });
    expect(link.closest('p')!.textContent).toContain(models.find((m) => m.id === 'femur')!.name);
    expect(link.closest('p')!.textContent).toContain('Jan Novák');
    await userEvent.click(within(progress()).getByRole('button', { name: '3. Distální konec' }));
    expect(screen.queryByRole('link', { name: 'https://example.org/femur' })).toBeNull();
  });

  it('the progress bar moves to subchapter 3: URL ?subchapter, its text, its model (CH-020)', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(within(progress()).getByRole('button', { name: '3. Distální konec' }));
    // #249: the fragment is the subchapter's heading (focus goes there; the shell scrolls only when it is off screen).
    expect(currentLocation()).toBe('/chapters/c1?subchapter=s3#content-s3');
    expect(document.getElementById('content-s3')?.textContent).toBe('Distální konec');
    expect(within(shownText()).getByRole('heading', { level: 2 }).textContent).toBe('Distální konec');
    expect(within(progress()).getByRole('button', { name: '3. Distální konec' }).getAttribute('aria-current')).toBe(
      'step',
    );
    expect(await screen.findByText('model tibia')).toBeTruthy();
    expect(screen.getByText(t('reader.progress.position', { current: 3, total: 3 }))).toBeTruthy();
  });

  it('a reload with ?subchapter keeps the subchapter; an unknown one is the start without an error', async () => {
    open('/chapters/c1?subchapter=s2');
    expect(await screen.findByText('Tělo je prohnuté.')).toBeTruthy();
    expect(shownText().textContent).toContain('Tělo kosti');
    cleanup();
    open('/chapters/c1?subchapter=neni');
    await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
    expect(shownText().textContent).toContain('Hlavice a krček');
  });

  it('"Obsah kapitoly" lists the subchapters with their sections and moves to one', async () => {
    open();
    await screen.findByText('model femur');
    const toggle = screen.getByRole('button', { name: t('reader.toc.open') });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByRole('list', { name: t('reader.toc.list') });
    expect(within(list).getByRole('link', { name: 'Krček' })).toBeTruthy();
    await userEvent.click(within(list).getByRole('button', { name: /Distální konec/ }));
    expect(currentLocation()).toBe('/chapters/c1?subchapter=s3#content-s3');
  });

  it('Předchozí / Další podkapitola at the bottom, no "Další kapitola" (R39), and back to the list', async () => {
    open('/chapters/c1?subchapter=s2');
    await screen.findByText('Tělo je prohnuté.');
    const nav = screen.getByRole('navigation', { name: t('reader.nav.label') });
    expect(
      within(nav)
        .getByRole('link', { name: /Předchozí podkapitola.*Hlavice a krček/ })
        .getAttribute('href'),
    ).toBe('/chapters/c1?subchapter=s1#content-s1');
    expect(
      within(nav)
        .getByRole('link', { name: /Další podkapitola.*Distální konec/ })
        .getAttribute('href'),
    ).toBe('/chapters/c1?subchapter=s3#content-s3');
    expect(within(nav).getAllByRole('link')).toHaveLength(2);
    // #720, WCAG 2.5.3: the short label a phone shows is for the eye only, and its word is in the link's name.
    for (const [short, long] of [
      ['reader.nav.previousShort', 'reader.nav.previous'],
      ['reader.nav.nextShort', 'reader.nav.next'],
    ] as const) {
      expect(within(nav).getByText(t(short)).getAttribute('aria-hidden')).toBe('true');
      expect(t(long)).toContain(t(short).replace(/[←→]/, '').trim());
    }
    expect(screen.getByRole('link', { name: t('reader.backToList') }).getAttribute('href')).toBe('/chapters');
  });
});

describe('reading progress (#88, R56)', () => {
  const putsOf = () => puts.map((p) => `${p.subchapterId}:${p.read}`);

  it('CH-030: opening a subchapter saves it as the last one (read: false); read only when its end is seen', async () => {
    open('/chapters/c1?subchapter=s2');
    await screen.findByText('Tělo je prohnuté.');
    await vi.waitFor(() => expect(putsOf()).toEqual(['s2:false']));
    // Nothing was read by opening it, clicking through, or waiting.
    expect(within(progress()).getByRole('button', { name: '2. Tělo kosti' }).hasAttribute('data-read')).toBe(false);
    expect(screen.getByText(t('reader.progress.count', { read: 0, total: 3 }))).toBeTruthy();
    clockSkew = 11_000; // the next write is not held by the 10 s window
    // Counted once the scene is there.
    await vi.waitFor(() => {
      reachEnd(1);
      expect(screen.getByText(t('reader.progress.count', { read: 1, total: 3 }))).toBeTruthy();
    });
    expect(within(progress()).getByRole('button', { name: '2. Tělo kosti (přečteno)' }).hasAttribute('data-read')).toBe(
      true,
    );
    await vi.waitFor(() => expect(putsOf()).toEqual(['s2:false', 's2:true']));
  });

  it('CH-030: the subchapters the server says were read are marked and counted ("Přečteno 2 z 3")', async () => {
    stored = { lastSubchapterId: 's2', readSubchapterIds: ['s1', 's2'] };
    open('/chapters/c1?subchapter=s3');
    expect(await screen.findByText(t('reader.progress.count', { read: 2, total: 3 }))).toBeTruthy();
    const marked = within(progress())
      .getAllByRole('button')
      .map((b) => b.hasAttribute('data-read'));
    expect(marked).toEqual([true, true, false]);
  });

  it('R56: at most one write per 10 s; what waits goes out when the reader leaves the page', async () => {
    open('/chapters/c1?subchapter=s1');
    await vi.waitFor(() => expect(putsOf()).toEqual(['s1:false']));
    await userEvent.click(within(progress()).getByRole('button', { name: '2. Tělo kosti' }));
    await userEvent.click(within(progress()).getByRole('button', { name: '3. Distální konec' }));
    // Two more steps opened inside the window: nothing more was sent yet …
    expect(putsOf()).toEqual(['s1:false']);
    // … leaving sends what is still needed, the last subchapter last.
    cleanup();
    // s2 only said "opened": the write of s3 replaces it (flush keeps the last subchapter last)
    await vi.waitFor(() => expect(putsOf()).toEqual(['s1:false', 's3:false']));
  });

  it("#389 CH-030: once a write is answered, the course page's progress is read again (a read that started before it is not the last word)", async () => {
    const queryClient = testQueryClient();
    let written = false;
    // The course page's progress (CoursePage.tsx): what it shows says whether its read started after the write.
    const courseProgress = new QueryObserver(queryClient, {
      queryKey: [COURSE_PROGRESS_KEY, 'K', ['c1']],
      queryFn: async () => written,
    });
    const unsubscribe = courseProgress.subscribe(() => undefined);
    try {
      let release!: () => void;
      putGate = new Promise((resolve) => (release = resolve));
      open('/chapters/c1?subchapter=s1&course=K', queryClient);
      const sentPuts = () => fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT');
      await vi.waitFor(() => expect(sentPuts()).toHaveLength(1));
      // The write is on its way; the course page has already read its progress (the race of the issue).
      await vi.waitFor(() => expect(courseProgress.getCurrentResult().data).toBe(false));
      written = true;
      await act(async () => release());
      await vi.waitFor(() => expect(courseProgress.getCurrentResult().data).toBe(true));
    } finally {
      unsubscribe();
    }
  });

  it("#430 CH-030: once a write is answered, the dashboard's reading list is read again (every page and size of it)", async () => {
    const queryClient = testQueryClient();
    let written = false;
    // The dashboard's "Rozečtené kapitoly" (apps/shell/src/dashboard/data.ts) and another page of the same list.
    const lists = [{ size: 20 }, { page: 1, size: 5 }].map((params) => {
      const observer = new QueryObserver(queryClient, {
        queryKey: getListChapterReadingProgressQueryKey(params),
        queryFn: async () => written,
      });
      return { observer, unsubscribe: observer.subscribe(() => undefined) };
    });
    try {
      let release!: () => void;
      putGate = new Promise((resolve) => (release = resolve));
      open('/chapters/c1?subchapter=s1', queryClient);
      const sentPuts = () => fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT');
      await vi.waitFor(() => expect(sentPuts()).toHaveLength(1));
      // The write is on its way; the dashboard has already read its list (the race of the issue).
      for (const { observer } of lists) await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe(false));
      written = true;
      await act(async () => release());
      for (const { observer } of lists) await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe(true));
    } finally {
      for (const { unsubscribe } of lists) unsubscribe();
    }
  });

  it('#430: while reading, nothing reads the reading list again (the dashboard is not on screen: its list is only marked stale)', async () => {
    const queryClient = testQueryClient();
    const listKey = getListChapterReadingProgressQueryKey({ size: 20 });
    // The dashboard was visited before the chapter: its list is in the cache (with its query function, so a refetch
    // would really read), with no one watching it.
    let listReads = 0;
    await queryClient.query({
      queryKey: listKey,
      queryFn: async () => {
        listReads += 1;
        return { elements: [], total: 0, page: 0, size: 20 };
      },
    });
    listReads = 0;
    open('/chapters/c1?subchapter=s1', queryClient);
    await screen.findByRole('region', { name: /^Text:/ });
    const sentPuts = () => fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT');
    await vi.waitFor(() => expect(sentPuts()).toHaveLength(1));
    // The answered PUT touched the list: marked stale, or (wrongly) read again.
    await vi.waitFor(() =>
      expect(listReads > 0 || queryClient.getQueryState(listKey)?.isInvalidated === true).toBe(true),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(listReads).toBe(0);
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
    expect(
      fetchSpy.mock.calls.filter(
        ([input]) => new URL(String(input), 'https://app').pathname === '/api/chapters/reading-progress',
      ),
    ).toEqual([]);
  });

  it('CH-031: without ?subchapter the chapter opens (replace) on the last subchapter of the progress', async () => {
    stored = { lastSubchapterId: 's3', readSubchapterIds: [] };
    open('/chapters/c1');
    expect(await screen.findByText('Malý CHOCHOLIK tu není, jen hrboly.')).toBeTruthy();
    expect(currentLocation()).toBe('/chapters/c1?subchapter=s3');
    expect(shownText().textContent).toContain('Distální konec');
  });

  it('#847: a link to a section of another subchapter, without ?subchapter, opens that subchapter for good', async () => {
    const block = chapter.content.blocks.find((b) => b.id === 'p1')!;
    const { data } = block;
    block.data = { text: '<a href="/chapters/c1#content-s3">na konec</a>' };
    try {
      live = true;
      render(browserRemote(i18n, '/chapters/c1?subchapter=s1'));
      const address = () => window.location.search + window.location.hash;
      await userEvent.click(await screen.findByRole('link', { name: 'na konec' }));
      await waitFor(() => expect(address()).toBe('?subchapter=s3#content-s3'));
      expect(shownText().textContent).toContain('Distální konec');
      // Any other fragment link (the start of the text, the skip link) stays in the subchapter.
      await followFragment();
      expect(address()).toBe('?subchapter=s3#main-content');
      expect(shownText().textContent).toContain('Distální konec');
      // The address was replaced, so Back goes where the reader came from.
      for (const before of ['?subchapter=s3#content-s3', '?subchapter=s1']) {
        await act(async () => window.history.back());
        await waitFor(() => expect(address()).toBe(before));
      }
      expect(shownText().textContent).toContain('Hlavice a krček');
    } finally {
      block.data = data;
    }
  });

  it('CH-068: a link in the text to a heading of another subchapter (#content-…) moves there from ?subchapter', async () => {
    const block = chapter.content.blocks.find((b) => b.id === 'p1')!;
    const { data } = block;
    block.data = { text: '<a href="#content-s3">na konec</a>' };
    try {
      live = true;
      render(browserRemote(i18n, '/chapters/c1?subchapter=s1'));
      const address = () => window.location.search + window.location.hash;
      await userEvent.click(await screen.findByRole('link', { name: 'na konec' }));
      await waitFor(() => expect(address()).toBe('?subchapter=s3#content-s3'));
      expect(shownText().textContent).toContain('Distální konec');
      // The address was replaced, so Back goes where the reader came from.
      await act(async () => window.history.back());
      await waitFor(() => expect(address()).toBe('?subchapter=s1'));
      expect(shownText().textContent).toContain('Hlavice a krček');
    } finally {
      block.data = data;
    }
  });

  it('CH-031: resuming never takes the page away: an h1 is on screen at every DOM change from the first render to the text (no layout shift)', async () => {
    stored = { lastSubchapterId: 's3', readSubchapterIds: [] };
    const gaps: string[] = [];
    const observer = new MutationObserver(() => {
      if (document.querySelector('h1') === null) gaps.push(currentLocation());
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      open('/chapters/c1');
      expect(await screen.findByText('Malý CHOCHOLIK tu není, jen hrboly.')).toBeTruthy();
      expect(currentLocation()).toBe('/chapters/c1?subchapter=s3');
    } finally {
      observer.disconnect();
    }
    expect(gaps).toEqual([]);
  });

  it('CH-031: an explicit ?subchapter wins over the saved last subchapter (no redirect)', async () => {
    stored = { lastSubchapterId: 's3', readSubchapterIds: [] };
    open('/chapters/c1?subchapter=s1');
    await screen.findByRole('region', { name: /^Text:/ });
    expect(currentLocation()).toBe('/chapters/c1?subchapter=s1');
    expect(shownText().textContent).toContain('Hlavice a krček');
  });

  it('#234: coming back within the app resumes on what the server has now, not on the progress cached from the last visit', async () => {
    const shared = testQueryClient();
    stored = { lastSubchapterId: 's2', readSubchapterIds: [] };
    open('/chapters/c1', shared);
    expect(await screen.findByText('Tělo je prohnuté.')).toBeTruthy();
    expect(currentLocation()).toBe('/chapters/c1?subchapter=s2');
    await vi.waitFor(() => expect(putsOf()).toContain('s2:false'));
    cleanup();
    // Meanwhile (another tab, the last flush of this one) the server moved on; this client's cache still says s2.
    stored = { lastSubchapterId: 's3', readSubchapterIds: [] };
    open('/chapters/c1', shared);
    expect(await screen.findByText('Malý CHOCHOLIK tu není, jen hrboly.')).toBeTruthy();
    expect(currentLocation()).toBe('/chapters/c1?subchapter=s3');
  });

  it('CH-031: a last subchapter that no longer exists, no progress, or a failed request: the start, no error', async () => {
    for (const setup of [
      () => (stored = { lastSubchapterId: 'deleted-meanwhile', readSubchapterIds: [] }),
      () => (stored = { lastSubchapterId: null, readSubchapterIds: [] }),
      () => (progressStatus = 503),
    ]) {
      setup();
      open('/chapters/c1');
      await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
      expect(shownText().textContent).toContain('Hlavice a krček');
      expect(currentLocation()).toBe('/chapters/c1');
      cleanup();
      progressStatus = 200;
    }
  });

  it('CH-031: going back to the introduction (no parameter) is not undone by the saved last subchapter', async () => {
    chapterContent = { blocks: [p('p0', 'Úvod kapitoly.'), ...chapter.content.blocks] };
    stored = { lastSubchapterId: 's2', readSubchapterIds: [] };
    open('/chapters/c1');
    await screen.findByText('Tělo je prohnuté.');
    expect(currentLocation()).toBe('/chapters/c1?subchapter=s2');
    await userEvent.click(within(progress()).getByRole('button', { name: t('reader.progress.intro') }));
    expect(await screen.findByText('Úvod kapitoly.')).toBeTruthy();
    expect(currentLocation()).toBe('/chapters/c1#chapter-text');
    expect(shownText().textContent).toContain('Úvod kapitoly.');
    // The introduction is not a subchapter: it is never written, never counted.
    expect(putsOf().some((w) => w.startsWith('null') || w.startsWith('p0'))).toBe(false);
    expect(screen.getByText(t('reader.progress.count', { read: 0, total: 3 }))).toBeTruthy();
  });

  it('a progress request that fails does not stop the text from reading (best effort)', async () => {
    progressStatus = 503;
    open('/chapters/c1?subchapter=s2');
    expect(await screen.findByText('Tělo je prohnuté.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('search in the chapter (#48)', () => {
  it('"chocholik" finds "chocholík" and "CHOCHOLIK" in two subchapters; Další moves to the second', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(screen.getByRole('button', { name: t('reader.toc.open') }));
    await userEvent.type(await screen.findByRole('searchbox', { name: t('reader.search.label') }), 'chocholik');
    const status = () =>
      screen.getByText((_, el) => el?.getAttribute('role') === 'status' && !!el.textContent?.includes('„'));
    expect(status().textContent).toBe(t('reader.search.count', { query: 'chocholik', count: 2, steps: 2 }));
    await userEvent.click(screen.getByRole('button', { name: t('reader.search.next') }));
    expect(screen.getByText(t('reader.search.at', { index: 1, count: 2, step: 1 }))).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: t('reader.search.next') }));
    expect(screen.getByText(t('reader.search.at', { index: 2, count: 2, step: 3 }))).toBeTruthy();
    // The second occurrence is in subchapter 3: the reader moved there.
    expect(currentLocation()).toBe('/chapters/c1?subchapter=s3');
    expect(shownText().textContent).toContain('CHOCHOLIK');
  });

  it('an occurrence inside an area link stays painted after the subchapter (and the link) re-renders', async () => {
    open();
    await screen.findByText('model femur');
    await screen.findByRole('button', { name: /velký chocholík/ });
    await userEvent.click(screen.getByRole('button', { name: t('reader.toc.open') }));
    await userEvent.type(await screen.findByRole('searchbox', { name: t('reader.search.label') }), 'chocholik');
    const next = () => screen.getByRole('button', { name: t('reader.search.next') });
    await userEvent.click(next()); // 1st occurrence: inside the area link in subchapter 1
    await userEvent.click(next()); // 2nd: subchapter 3, the area link of subchapter 1 becomes plain text
    expect(await screen.findByText('model tibia')).toBeTruthy();
    await userEvent.click(next()); // back to the 1st
    expect(await screen.findByText('model femur')).toBeTruthy();
    await vi.waitFor(() =>
      expect(painted.get('mish-chapter-search-current')?.map((r) => r.toString())).toEqual(['chocholík']),
    );
    expect(painted.get('mish-chapter-search')!.map((r) => r.toString())).toEqual(['chocholík', 'CHOCHOLIK']);
  });

  it('nothing found says so; the list keeps subchapters whose title matches', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(screen.getByRole('button', { name: t('reader.toc.open') }));
    const field = await screen.findByRole('searchbox', { name: t('reader.search.label') });
    await userEvent.type(field, 'telo');
    const list = screen.getByRole('list', { name: t('reader.toc.list') });
    // The heading and the paragraph of subchapter 2 (headings are text too).
    expect(
      within(list)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['2Tělo kosti2 výskyty']);
    await userEvent.clear(field);
    await userEvent.type(field, 'acetabulum');
    expect(screen.getByText(t('reader.search.none', { query: 'acetabulum' }))).toBeTruthy();
    expect(screen.getByText(t('reader.toc.noMatch'))).toBeTruthy();
  });
});

describe('the contents panel and the search bar (#613)', () => {
  const toggle = () => screen.getByRole('button', { name: t('reader.toc.open') });
  const nav = () => screen.getByRole('navigation', { name: t('reader.nav.label') });

  it('Escape and "Zavřít obsah" close the panel and give the keyboard back to its button', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(toggle());
    const panel = screen.getByRole('region', { name: t('reader.toc.list') });
    expect(document.activeElement).toBe(panel);
    await userEvent.keyboard('{Escape}');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle());
    await userEvent.click(toggle());
    await userEvent.click(within(panel).getByRole('button', { name: t('reader.toc.close') }));
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle());
  });

  it('the keyboard leaving the panel closes it', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(toggle());
    act(() => screen.getByRole('link', { name: t('reader.backToList') }).focus());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('Shift+Tab out of the panel closes it, onto the toggle too; nothing under the panel gets the keyboard', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(toggle());
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('Escape closes the panel wherever the focus is', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(toggle());
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    await userEvent.keyboard('{Escape}');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle());
  });

  it('the focus a browser puts back on the fragment’s target does not close the panel', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(toggle());
    const panel = screen.getByRole('region', { name: t('reader.toc.list') });
    // WebKit does this once a lazy chunk has loaded: the search field's, at the first opening of the panel.
    window.history.replaceState(null, '', '#chapter-text');
    act(() => screen.getByRole('region', { name: /^Text:/ }).focus());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(panel);
    window.history.replaceState(null, '', window.location.pathname);
  });

  it('an occurrence closes the panel; the bar moves on and "Ukončit hledání" ends the search', async () => {
    open();
    await screen.findByText('model femur');
    await userEvent.click(toggle());
    await userEvent.type(await screen.findByRole('searchbox', { name: t('reader.search.label') }), 'chocholik{Enter}');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(within(nav()).queryAllByRole('link')).toHaveLength(0);
    expect(within(nav()).getByRole('status').textContent).toBe(t('reader.search.at', { index: 1, count: 2, step: 1 }));
    expect(document.activeElement).toBe(within(nav()).getByRole('button', { name: t('reader.search.next') }));
    await userEvent.click(within(nav()).getByRole('button', { name: t('reader.search.end') }));
    expect(within(nav()).getByRole('link', { name: /Další podkapitola/ })).toBeTruthy();
    expect(painted.get('mish-chapter-search') ?? []).toHaveLength(0);
    expect(document.activeElement).toBe(screen.getByRole('region', { name: /^Text:/ }));
  });
});

describe('the size of the scene (#613)', () => {
  const columns = () => screen.getByTestId('scene').closest('section')!.parentElement!;
  const scrolled = vi.fn();
  const revealed = vi.fn();
  beforeEach(() => {
    vi.stubGlobal('scrollTo', scrolled);
    Element.prototype.scrollIntoView = revealed;
  });
  afterEach(() => {
    scrolled.mockClear();
    revealed.mockClear();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('"Zvětšit model" hides the text and gives it back at the same place; another step shows the text', async () => {
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 420 });
    await userEvent.click(screen.getByRole('button', { name: t('reader.model.enlarge') }));
    expect(columns().hasAttribute('data-enlarged')).toBe(true);
    // The scene's own place, not the top of the page (the student preview lies far down its page).
    expect(revealed.mock.contexts.at(-1)).toBe(columns());
    await userEvent.click(screen.getByRole('button', { name: t('reader.model.back') }));
    expect(columns().hasAttribute('data-enlarged')).toBe(false);
    expect(scrolled).toHaveBeenLastCalledWith({ top: 420, behavior: 'instant' });
    await userEvent.click(screen.getByRole('button', { name: t('reader.model.enlarge') }));
    await userEvent.click(within(progress()).getByRole('button', { name: '2. Tělo kosti' }));
    expect(columns().hasAttribute('data-enlarged')).toBe(false);
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
  });

  it('"Sbalit model" collapses the scene and keeps it; a term of the text opens it again', async () => {
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    const link = await screen.findByRole('button', { name: /velký chocholík/ });
    const scene = screen.getByTestId('scene');
    await userEvent.click(screen.getByRole('button', { name: t('reader.model.collapse') }));
    expect(columns().hasAttribute('data-collapsed')).toBe(true);
    expect(screen.getByRole('button', { name: t('reader.model.expand') }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('scene')).toBe(scene);
    // #858: the handle is the way back; the keyboard went to it.
    const handle = screen.getByRole('button', { name: t('reader.model.expand') });
    expect(document.activeElement).toBe(handle);
    await userEvent.click(link);
    expect(columns().hasAttribute('data-collapsed')).toBe(false);
    expect(screen.queryByRole('button', { name: t('reader.model.expand') })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: t('reader.model.collapse') }));
    await userEvent.click(screen.getByRole('button', { name: t('reader.model.expand') }));
    expect(columns().hasAttribute('data-collapsed')).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t('reader.model.collapse') }));
  });

  /** The window's width in rem, for the queries of the reader; the returned function changes it. */
  const stubWidth = (rem: number) => {
    const listeners = new Set<() => void>();
    let width = rem;
    vi.stubGlobal('matchMedia', (query: string) => {
      const [, op, limit] = /width (>=|<) (\d+)rem/.exec(query) ?? [];
      return {
        get matches() {
          return op === '<' ? width < Number(limit) : op === '>=' && width >= Number(limit);
        },
        media: query,
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
      };
    });
    return (next: number) =>
      act(() => {
        width = next;
        for (const listener of [...listeners]) listener();
      });
  };

  it('a collapsed model is shown again from 64rem, where nothing offers to show it', async () => {
    const resize = stubWidth(48);
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    await userEvent.click(screen.getByRole('button', { name: t('reader.model.collapse') }));
    resize(80);
    expect(columns().hasAttribute('data-collapsed')).toBe(false);
    expect(screen.getByRole('button', { name: t('reader.chapterText.hide') })).toBeTruthy();
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it('an enlarged model ends on a phone’s width, where nothing offers the way back', async () => {
    const resize = stubWidth(48);
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    await userEvent.click(screen.getByRole('button', { name: t('reader.model.enlarge') }));
    resize(24);
    expect(columns().hasAttribute('data-enlarged')).toBe(false);
    expect(screen.getByRole('button', { name: t('reader.model.enlarge') })).toBeTruthy();
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it('#864: from 64rem the arrow hides the text and gives it back at the same line, keeping the keyboard', async () => {
    stubWidth(80);
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    const scene = screen.getByTestId('scene');
    const arrow = screen.getByRole('button', { name: t('reader.chapterText.hide') });
    expect(arrow.getAttribute('aria-expanded')).toBe('true');
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 420 });
    await userEvent.click(arrow);
    expect(columns().hasAttribute('data-enlarged')).toBe(true);
    expect(screen.getByRole('button', { name: t('reader.chapterText.show') })).toBe(arrow);
    expect(arrow.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(arrow);
    await userEvent.keyboard('{Enter}');
    expect(columns().hasAttribute('data-enlarged')).toBe(false);
    expect(scrolled).toHaveBeenLastCalledWith({ top: 420, behavior: 'instant' });
    expect(document.activeElement).toBe(arrow);
    expect(screen.getByTestId('scene')).toBe(scene);
    // Another step shows its text.
    await userEvent.click(arrow);
    await userEvent.click(within(progress()).getByRole('button', { name: '2. Tělo kosti' }));
    expect(columns().hasAttribute('data-enlarged')).toBe(false);
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it('#864: narrower than 64rem there is no arrow', async () => {
    stubWidth(48);
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    expect(screen.queryByRole('button', { name: t('reader.chapterText.hide') })).toBeNull();
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  describe('whether the narrow scene sticks', () => {
    const before = { innerWidth: window.innerWidth, innerHeight: window.innerHeight };
    const callbacks = new Set<() => void>();
    const observed: Element[] = [];
    const frames: FrameRequestCallback[] = [];
    const resize = (width: number, height: number) => {
      vi.stubGlobal('innerWidth', width);
      vi.stubGlobal('innerHeight', height);
      act(() => void window.dispatchEvent(new Event('resize')));
    };
    const stuck = () => !columns().hasAttribute('data-loose');
    const show = async (width: number, height: number) => {
      vi.stubGlobal('innerWidth', width);
      vi.stubGlobal('innerHeight', height);
      open('/chapters/c1?subchapter=s1');
      await screen.findByText('model femur');
    };
    beforeEach(() => {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(private callback: () => void) {}
          observe(target: Element) {
            observed.push(target);
            callbacks.add(this.callback);
          }
          disconnect() {
            callbacks.delete(this.callback);
          }
          unobserve() {}
        },
      );
    });
    afterEach(() => {
      vi.stubGlobal('innerWidth', before.innerWidth);
      vi.stubGlobal('innerHeight', before.innerHeight);
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => (cb(0), 0));
      delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
      document.documentElement.style.fontSize = '';
      callbacks.clear();
      observed.length = 0;
      frames.length = 0;
    });

    it.each([
      [320, 568, '16px', false],
      [360, 560, '16px', false],
      [375, 667, '16px', true],
      [390, 844, '16px', true],
      [768, 1024, '16px', true],
      [375, 667, '32px', false],
      [390, 844, '32px', false],
      [430, 932, '32px', false],
      [768, 1024, '32px', true],
    ])('%i x %i with text of %s: %s', async (width, height, fontSize, expected) => {
      document.documentElement.style.fontSize = fontSize;
      await show(width, height);
      expect(stuck()).toBe(expected);
    });

    it('not from the height of the scene: tall rows or an opened panel do not move it', async () => {
      await show(390, 844);
      const section = screen.getByTestId('scene').closest('section')!;
      vi.spyOn(section, 'getBoundingClientRect').mockReturnValue({ height: 700, top: 0, bottom: 700 } as DOMRect);
      act(() => callbacks.forEach((callback) => callback()));
      expect(stuck()).toBe(true);
      expect(columns().style.getPropertyValue('--reader-scene')).toBe('700px');
    });

    it('a toolbar of the browser keeps the decision, a turned window makes a new one', async () => {
      await show(375, 640);
      expect(stuck()).toBe(true);
      resize(375, 580);
      expect(stuck()).toBe(true);
      resize(375, 640);
      expect(stuck()).toBe(true);
      resize(375, 500);
      expect(stuck()).toBe(false);
      expect(columns().style.getPropertyValue('--reader-scene')).toBe('0px');
      resize(768, 1024);
      expect(stuck()).toBe(true);
    });

    it('the stuck scene knows how much the end of the text column takes: the bar and the padding under it', async () => {
      await show(390, 844);
      const nav = screen.getByRole('navigation', { name: t('reader.nav.label') });
      Object.defineProperty(nav, 'offsetHeight', { configurable: true, value: 90 });
      (nav.parentElement as HTMLElement).style.paddingBlockEnd = '32px';
      expect(observed).toContain(nav);
      act(() => callbacks.forEach((callback) => callback()));
      expect(columns().style.getPropertyValue('--reader-end')).toBe('122px');
    });

    it('a change of the text size decides again, in the next frame and not in the report of the observer', async () => {
      await show(390, 844);
      // Not the page: what another observer makes taller would be reported late (a "ResizeObserver loop").
      expect(observed).not.toContain(document.documentElement);
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
      document.documentElement.style.fontSize = '32px';
      act(() => callbacks.forEach((callback) => callback()));
      expect(stuck()).toBe(true);
      act(() => frames.splice(0).forEach((frame) => frame(0)));
      expect(stuck()).toBe(false);
    });
  });

  it('the link of the area the scene has selected is marked', async () => {
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    const link = () => within(shownText()).getByRole('button', { name: /velký chocholík/ });
    await within(shownText()).findByRole('button', { name: /velký chocholík/ });
    act(() => chooseInViewer('#ff0000'));
    expect(link().getAttribute('aria-pressed')).toBe('true');
    act(() => chooseInViewer('#00ff00'));
    expect(link().getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(link());
    expect(link().getAttribute('aria-pressed')).toBe('true');
  });

  it('a model that is not available keeps the column of the scene, which says why; nothing to enlarge', async () => {
    models = [{ id: 'femur', name: 'Stehenní kost', model: { id: 'f1' } }];
    render(remote(i18n, '/chapters/c1?subchapter=s3'));
    const notice = await screen.findByText(t('reader.model.unavailable.title'));
    const root = notice.closest('section')!.parentElement!;
    expect(root.hasAttribute('data-notice')).toBe(true);
    expect(root.hasAttribute('data-plain')).toBe(false);
    expect(screen.queryByRole('button', { name: t('reader.model.enlarge') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('reader.model.collapse') })).toBeNull();
  });

  it('without WebGL 2 one column from the first drawing, what stands for the model before the text', async () => {
    const context = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    try {
      open('/chapters/c1?subchapter=s1');
      const scene = await screen.findByTestId('scene');
      expect(scene.closest('[data-plain]')).not.toBeNull();
      // #992: the one column takes the width of a page from the template.
      expect(scene.closest('[data-page-column]')).not.toBeNull();
      const text = screen.getByRole('region', { name: /^Text:/ });
      expect(scene.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByRole('button', { name: t('reader.model.enlarge') })).toBeNull();
    } finally {
      HTMLCanvasElement.prototype.getContext = context;
    }
  });
});

describe('area links and unavailable models', () => {
  it('an area link of the model on screen is a button; Enter highlights the area in the viewer', async () => {
    open();
    await screen.findByText('model femur');
    const link = await screen.findByRole('button', { name: /velký chocholík/ });
    link.focus();
    await userEvent.keyboard('{Enter}');
    expect(highlighted).toHaveBeenCalledWith('femur', 'mask', '#ff0000');
  });

  it('a model the student may not see (draft): "Model teď není dostupný" and the text still reads', async () => {
    models = [{ id: 'femur', name: 'Stehenní kost', model: { id: 'f1' } }];
    render(remote(i18n, '/chapters/c1?subchapter=s3'));
    // `open` resets models; here only femur is returned, tibia (subchapter 3) is a draft.
    const unavailable = await screen.findByText(t('reader.model.unavailable.title'));
    // In the box of the viewer's slot, so the swap from the loading box moves nothing (CLS).
    expect(unavailable.closest('[class*="notice"]')).not.toBeNull();
    // The viewer is not mounted for a model the reader may not see.
    expect(screen.queryByTestId('scene')).toBeNull();
    expect(shownText().textContent).toContain('Malý CHOCHOLIK');
  });
});

describe('the area a subchapter opens on (#615, CH-053)', () => {
  const green = '#00ff00';
  const red = '#ff0000';
  const femurAreas = {
    id: 'femur',
    name: 'Stehenní kost',
    model: { id: 'f1' },
    otherTextures: [
      {
        id: 'mask',
        areas: [
          { areaId: 'a-choch', color: red, name: 'Velký chocholík' },
          { areaId: 'a-neck', color: green, name: 'Krček' },
        ],
      },
    ],
  };
  const main = (headingBlockId: string, areaId = 'a-neck') => ({ headingBlockId, textureId: 'mask', areaId });
  /** Opens the chapter and waits for the viewer of its first step. */
  async function openWith(mainAreas: unknown[], path = '/chapters/c1') {
    chapterExtra = { mainAreas };
    const view = open(path);
    models = [femurAreas, models[1]!];
    await screen.findByTestId('scene');
    return view;
  }
  const next = async (title: string) => {
    await userEvent.click(screen.getByRole('link', { name: new RegExp(`${t('reader.nav.next')}.*${title}`) }));
    await waitFor(() => expect(screen.getByRole('region', { name: t('reader.text', { title }) })).toBeTruthy());
  };
  const back = async (title: string) => {
    await userEvent.click(screen.getByRole('link', { name: new RegExp(`${t('reader.nav.previous')}.*${title}`) }));
    await waitFor(() => expect(screen.getByRole('region', { name: t('reader.text', { title }) })).toBeTruthy());
  };

  it('its main area, once', async () => {
    await openWith([main('s1')]);
    await waitFor(() => expect(highlighted.mock.calls).toEqual([['femur', 'mask', green]]));
  });

  it('without one, or with a lost one, the first area its text links to', async () => {
    await openWith([main('s1', 'a-gone')]);
    await waitFor(() => expect(highlighted.mock.calls).toEqual([['femur', 'mask', red]]));
  });

  it('with neither, the whole model: the camera leaves the previous area', async () => {
    await openWith([main('s1')]);
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(1));
    expect(whole).not.toHaveBeenCalled();
    await next('Tělo kosti');
    await waitFor(() => expect(whole).toHaveBeenCalledTimes(1));
    expect(highlighted).toHaveBeenCalledTimes(1);
  });

  it('two steps with the same model and area: the camera is flown to it again', async () => {
    await openWith([main('s1'), main('s2')]);
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(1));
    expect(refocused).not.toHaveBeenCalled();
    await next('Tělo kosti');
    await waitFor(() => expect(refocused).toHaveBeenCalledTimes(1));
  });

  it('a subchapter opened again shows what the reader chose there', async () => {
    await openWith([main('s1')]);
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(1));
    act(() => chooseInViewer(red));
    await next('Tělo kosti');
    await back('Hlavice a krček');
    await waitFor(() => expect(highlighted.mock.calls.at(-1)).toEqual(['femur', 'mask', red]));
  });

  it('a choice cleared by the reader stays cleared', async () => {
    await openWith([main('s1'), main('s2')]);
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(1));
    act(() => chooseInViewer(null));
    await next('Tělo kosti');
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(2));
    await back('Hlavice a krček');
    await waitFor(() => expect(whole).toHaveBeenCalledTimes(1));
    expect(highlighted).toHaveBeenCalledTimes(2);
  });

  it('through another model and back: the main area again, the drop of the selection is no choice', async () => {
    await openWith([main('s2')], '/chapters/c1?subchapter=s2');
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(1));
    await next('Distální konec');
    await back('Tělo kosti');
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(2));
  });

  it('with neither, the whole model also after the reader cleared the selection', async () => {
    await openWith([main('s1')]);
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(1));
    act(() => chooseInViewer(null));
    await next('Tělo kosti');
    await waitFor(() => expect(whole).toHaveBeenCalledTimes(1));
  });

  it('the default view is the viewer’s from the moment it is asked for, whatever it can do right away', async () => {
    chapterContent = {
      blocks: [
        h1('s1', 'Hlavice a krček'),
        p('p1', 'x'),
        h1('s2', 'Tělo kosti'),
        p('p2', 'y'),
        h1('s3', 'Distální konec'),
        p('p3', 'z'),
      ],
    };
    chapterExtra = { mainAreas: [main('s1')], subchapterModels: [] };
    open('/chapters/c1');
    models = [femurAreas];
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(1));
    await next('Tělo kosti');
    await waitFor(() => expect(whole).toHaveBeenCalledTimes(1));
    // A viewer not ready yet (mounted anew) keeps or needs nothing: a camera turned there is not reset.
    await next('Distální konec');
    expect(whole).toHaveBeenCalledTimes(1);
  });

  it('once the whole model is shown, the camera the reader turns there stays on the next one without an area', async () => {
    chapterContent = {
      blocks: [
        h1('s1', 'Hlavice a krček'),
        p('p1', 'x'),
        h1('s2', 'Tělo kosti'),
        p('p2', 'y'),
        h1('s3', 'Distální konec'),
        p('p3', 'z'),
      ],
    };
    chapterExtra = { mainAreas: [main('s1')], subchapterModels: [] };
    open('/chapters/c1');
    models = [femurAreas];
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(1));
    await next('Tělo kosti');
    await waitFor(() => expect(whole).toHaveBeenCalledTimes(1));
    await next('Distální konec');
    expect(whole).toHaveBeenCalledTimes(1);
  });

  it('a model an area moved the camera on: the next one without an area is whole, on another model', async () => {
    const tibia = { ...femurAreas, id: 'tibia', name: 'Holenní kost', model: { id: 'f2' } };
    chapterContent = { blocks: [h1('s1', 'Hlavice a krček'), p('p1', 'x'), h1('s2', 'Tělo kosti'), p('p2', 'y')] };
    chapterExtra = { mainAreas: [main('s1')], subchapterModels: [{ headingBlockId: 's2', modelId: 'tibia' }] };
    open('/chapters/c1');
    models = [femurAreas, tibia];
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(1));
    await next('Tělo kosti');
    await waitFor(() => expect(whole).toHaveBeenCalledTimes(1));
  });

  it('where no area was ever shown, a camera the reader turned stays', async () => {
    chapterContent = { blocks: [h1('s1', 'Hlavice a krček'), p('p1', 'x'), h1('s2', 'Tělo kosti'), p('p2', 'y')] };
    await openWith([]);
    await next('Tělo kosti');
    expect([highlighted.mock.calls, whole.mock.calls]).toEqual([[], []]);
  });

  it('from an area on one model to another model: its own area, the drop is not a cleared choice', async () => {
    const tibia = { ...femurAreas, id: 'tibia', name: 'Holenní kost', model: { id: 'f2' } };
    chapterExtra = { mainAreas: [main('s2'), main('s3', 'a-choch')] };
    open('/chapters/c1?subchapter=s2');
    models = [femurAreas, tibia];
    await waitFor(() => expect(highlighted).toHaveBeenCalledWith('femur', 'mask', green));
    await next('Distální konec');
    await waitFor(() => expect(highlighted.mock.calls.at(-1)).toEqual(['tibia', 'mask', red]));
  });

  it('new data about the models does not move the model again', async () => {
    const queryClient = testQueryClient();
    chapterExtra = { mainAreas: [main('s1')] };
    open('/chapters/c1', queryClient);
    models = [femurAreas, models[1]!];
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(1));
    models = [{ ...femurAreas, name: 'Femur' }, models[1]!];
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(screen.getByText(new RegExp('Femur'))).toBeTruthy());
    expect(highlighted).toHaveBeenCalledTimes(1);
  });

  it('a link to an area of a model that is not on screen is plain text, so nothing waits for that model', async () => {
    const other = area('jinde').replace('data-model-id="femur"', 'data-model-id="tibia"');
    chapterContent = { blocks: [h1('s1', 'Hlavice a krček'), p('p1', `${area('tady')} ${other}`)] };
    await openWith([]);
    // The link of the model on screen has become a button by now; the other one stays text.
    await waitFor(() => expect(screen.getByRole('button', { name: 'tady' })).toBeTruthy());
    expect(screen.getByText('jinde')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'jinde' })).toBeNull();
  });

  it('is not an area the reader selected: nothing is collected for the heatmap', async () => {
    await openWith([main('s1')]);
    await waitFor(() => expect(highlighted).toHaveBeenCalledTimes(1));
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/analytics'))).toEqual([]);
  });
});

describe('the models cannot be loaded', () => {
  it('an outage of the models batch is an error with Zkusit znovu, not "Model teď není dostupný"; the text reads', async () => {
    batchStatus = 503;
    open();
    expect(await screen.findByText(t('reader.model.error'), {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByText(t('reader.model.unavailable.title'))).toBeNull();
    expect(shownText().textContent).toContain('Hlavice a krček');
    // A notice, not a model: nothing to collapse, and on a phone nothing lies over its words.
    const columns = screen.getByText(t('reader.model.error')).closest('[data-notice]');
    expect(columns).not.toBeNull();
    expect(screen.queryByRole('button', { name: t('reader.model.collapse') })).toBeNull();
    // Zkusit znovu asks again; once the batch answers, the model is shown.
    batchStatus = 200;
    await userEvent.click(screen.getByRole('button', { name: t('common.retry') }));
    expect(await screen.findByText('model femur')).toBeTruthy();
  });
});

describe('a chapter that cannot be read', () => {
  it.each([404, 400])(
    '#993 %s: the page of content that cannot be opened, with no technical details, joining by a code and a way back',
    async (status) => {
      chapterStatus = status;
      open();
      expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
      expect(
        screen.getByText(`${i18n.t('common:unavailable.text')} ${i18n.t('common:unavailable.code')}`),
      ).toBeTruthy();
      expect(screen.queryByText(/NOT_FOUND|404/)).toBeNull();
      expect(screen.getByRole('link', { name: i18n.t('common:unavailable.join') }).getAttribute('href')).toBe(
        '/courses/join',
      );
      expect(screen.getByRole('link', { name: t('reader.backToList') })).toBeTruthy();
      // A missing chapter is not asked again (no back-off before the page, DEVCR-M2-8 MINOR 5).
      const asked = fetchSpy.mock.calls.filter(
        ([u]) => new URL(String(u), 'https://app').pathname === '/api/chapters/c1',
      );
      expect(asked).toHaveLength(1);
    },
  );

  it.each([404, 403])('#756 %s, opened directly: the focus is on the heading', async (status) => {
    chapterStatus = status;
    open();
    const heading = await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('#756: a read on window focus does not take the focus to the heading again', async () => {
    chapterStatus = 404;
    const client = testQueryClient();
    open('/chapters/c1', client);
    const heading = await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(
      screen
        .getByText(`${i18n.t('common:unavailable.text')} ${i18n.t('common:unavailable.code')}`)
        .closest('[data-error-view]'),
    ).not.toBeNull();
    screen.getByRole('link', { name: t('reader.backToList') }).focus();
    await act(async () => {
      await client.refetchQueries();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(document.activeElement).not.toBe(screen.getByRole('heading', { level: 1 }));
  });

  // D7: whatever 4xx the chapter answers (malformed id, refused, unknown or removed, withdrawn), the page in a course
  // is the same – one text, the same two links, no "Zkusit znovu", no second request – so it tells nothing about the
  // chapter.
  let firstPage: string | null = null;
  it.each([404, 400, 403, 410])(
    '#389 %s with ?course=: a way back to the course, one neutral text, no "the link is incomplete" hint (D7)',
    async (status) => {
      chapterStatus = status;
      open('/chapters/c1?course=K');
      expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
      const text = screen.getByText(`${i18n.t('common:unavailable.text')} ${i18n.t('common:unavailable.code')}`);
      expect(screen.queryByText(/NOT_FOUND|40\d|410/)).toBeNull();
      expect(screen.queryByRole('button', { name: t('common.retry') })).toBeNull();
      const actions = text.parentElement!;
      const links = within(actions).getAllByRole('link');
      expect(links.map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
        [i18n.t('common:unavailable.join'), '/courses/join'],
        [t('reader.course.back'), '/courses/K'],
        [t('reader.backToList'), '/chapters'],
      ]);
      // Joining is the primary link for a student, the ways back the quiet ones.
      expect(links[0]!.className).not.toBe(links[1]!.className);
      expect(links[1]!.className).toBe(links[2]!.className);
      // Byte for byte the same page for every status.
      firstPage ??= actions.outerHTML;
      expect(actions.outerHTML).toBe(firstPage);
      const asked = fetchSpy.mock.calls.filter(
        ([u]) => new URL(String(u), 'https://app').pathname === '/api/chapters/c1',
      );
      expect(asked).toHaveLength(1);
      await userEvent.click(links[1]!);
      await waitFor(() => expect(currentLocation()).toBe('/courses/K'));
    },
  );

  it(
    '#389 an outage with ?course= keeps its text and Zkusit znovu, and also leads back to the course',
    { timeout: 15_000 },
    async () => {
      chapterStatus = 503;
      await act(async () => open('/chapters/c1?course=K'));
      expect(
        await screen.findByRole('heading', { level: 1, name: t('reader.error.title') }, { timeout: 8000 }),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: t('common.retry') })).toBeTruthy();
      expect(
        screen.queryByText(`${i18n.t('common:unavailable.text')} ${i18n.t('common:unavailable.code')}`),
      ).toBeNull();
      expect(screen.getByRole('link', { name: t('reader.course.back') }).getAttribute('href')).toBe('/courses/K');
    },
  );

  it('an outage shows the catalogue text and Zkusit znovu', { timeout: 15_000 }, async () => {
    chapterStatus = 503;
    await act(async () => open());
    // An outage is asked twice more (1 s + 2 s back-off) before the page gives up.
    expect(
      await screen.findByRole('heading', { level: 1, name: t('reader.error.title') }, { timeout: 8000 }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: t('common.retry') })).toBeTruthy();
  });
});

describe('PV-13: a chapter that disappears while it is open', () => {
  it('reading it again answers 404 → "Kapitola už není dostupná" and the way to the list, not the generic error', async () => {
    const queryClient = testQueryClient();
    open('/chapters/c1?subchapter=s2', queryClient);
    expect(await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeTruthy();
    chapterStatus = 404;
    await act(() => queryClient.invalidateQueries({ queryKey: getGetChapterQueryKey('c1') }));
    expect(await screen.findByRole('heading', { level: 1, name: t('reader.gone.title') })).toBeTruthy();
    expect(screen.getByText(t('reader.gone.text'))).toBeTruthy();
    expect(screen.queryByRole('heading', { name: i18n.t('common:unavailable.title') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('common.retry') })).toBeNull();
    await userEvent.click(screen.getByRole('link', { name: t('reader.backToList') }));
    // MemoryRouter navigates in a transition, and the listing is a React.lazy page rendered here for the first time:
    // the location commits only once that chunk resolves, which can be after the click returns (it did on CI).
    await waitFor(() => expect(currentLocation()).toBe('/chapters'));
  });

  it('#389 with ?course=: "Kapitola už není dostupná" also leads back to the course', async () => {
    const queryClient = testQueryClient();
    open('/chapters/c1?subchapter=s2&course=K', queryClient);
    expect(await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeTruthy();
    chapterStatus = 404;
    await act(() => queryClient.invalidateQueries({ queryKey: getGetChapterQueryKey('c1') }));
    expect(await screen.findByRole('heading', { level: 1, name: t('reader.gone.title') })).toBeTruthy();
    expect(screen.getByRole('link', { name: t('reader.course.back') }).getAttribute('href')).toBe('/courses/K');
    expect(screen.getByRole('link', { name: t('reader.backToList') })).toBeTruthy();
  });

  it('round 2 (NIT-4): reading it again answers 403 (the access ended) → the same page', async () => {
    const queryClient = testQueryClient();
    open('/chapters/c1?subchapter=s2', queryClient);
    expect(await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeTruthy();
    chapterStatus = 403;
    await act(() => queryClient.invalidateQueries({ queryKey: getGetChapterQueryKey('c1') }));
    expect(await screen.findByRole('heading', { level: 1, name: t('reader.gone.title') })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: i18n.t('common:unavailable.title') })).toBeNull();
  });

  it('the reading progress answers 404 → the chapter is read again, and its 404 shows the same page', async () => {
    const queryClient = testQueryClient();
    open('/chapters/c1?subchapter=s2', queryClient);
    expect(await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeTruthy();
    const reads = () =>
      fetchSpy.mock.calls.filter(([u]) => new URL(String(u), 'https://app').pathname === '/api/chapters/c1').length;
    const before = reads();
    progressStatus = 404;
    chapterStatus = 404;
    await act(() => queryClient.invalidateQueries({ queryKey: getGetChapterReadingProgressQueryKey('c1') }));
    expect(await screen.findByRole('heading', { level: 1, name: t('reader.gone.title') })).toBeTruthy();
    expect(reads()).toBe(before + 1);
  });

  it('a stray 404 of the progress while the chapter is still there changes nothing', async () => {
    const queryClient = testQueryClient();
    open('/chapters/c1?subchapter=s2', queryClient);
    expect(await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeTruthy();
    progressStatus = 404;
    await act(() => queryClient.invalidateQueries({ queryKey: getGetChapterReadingProgressQueryKey('c1') }));
    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.filter(([u]) => new URL(String(u), 'https://app').pathname === '/api/chapters/c1').length,
      ).toBeGreaterThan(1),
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeTruthy();
    expect(screen.queryByText(t('reader.gone.title'))).toBeNull();
  });
});

describe('images by id (R58, V11-5)', () => {
  it('an image stored by id is fetched with the token and shown as a blob: URL; one that cannot load says so', async () => {
    const blocks = chapter.content.blocks;
    const image = (id: string, imageId: string, alt: string) => ({
      id,
      type: 'image',
      data: { file: { imageId }, width: 40, height: 30, alt, caption: '', credit: { author: 'Jan Novák' } },
    });
    // The reading-progress fixture (#217) serves `chapterContent`; afterEach resets it.
    chapterContent = {
      blocks: [
        blocks[0]!,
        image('i1', IMAGE_OK, 'Hlavice zepředu'),
        image('i2', IMAGE_GONE, 'Chybí'),
        ...blocks.slice(1),
      ],
    };
    const created: string[] = [];
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      // A real Blob, as the browser requires (a string here was the bug the stack run found).
      if (!(blob instanceof Blob)) throw new TypeError('not a Blob');
      created.push('blob:x');
      return 'blob:https://app/img-1';
    };
    URL.revokeObjectURL = () => undefined;
    try {
      open();
      // The place is reserved (role img, sized by the data) until the file arrives.
      await screen.findByRole('img', { name: 'Hlavice zepředu' });
      // Lazy: nothing is asked for before the picture comes near the screen.
      expect(fetchSpy.mock.calls.some(([input]) => String(input).includes('/api/chapters/images/'))).toBe(false);
      comeNear('Hlavice zepředu', 'Chybí');
      await waitFor(() =>
        expect(screen.getByRole('img', { name: 'Hlavice zepředu' }).getAttribute('src')).toBe('blob:https://app/img-1'),
      );
      const img = screen.getByRole('img', { name: 'Hlavice zepředu' });
      expect(img.getAttribute('width')).toBe('40');
      // CH-069: the origin of the work stands under the picture.
      expect(screen.getAllByText(i18n.t('common:origin.authorOf', { name: 'Jan Novák' }))).toHaveLength(2);
      // One that cannot load says so instead of leaving a hole.
      await screen.findByText(t('reader.imageFailed'));
      expect(screen.queryByRole('img', { name: 'Chybí' })).toBeNull();
      const asked = fetchSpy.mock.calls.map(([input]) => new URL(String(input), 'https://app').pathname);
      expect(asked).toContain(`/api/chapters/images/${IMAGE_OK}`);
      expect(created).toHaveLength(1);
    } finally {
      Object.assign(URL, { createObjectURL, revokeObjectURL });
    }
  });

  it('CH-033: a chapter with many pictures asks for at most four at a time, the rest wait their turn', async () => {
    const blocks = chapter.content.blocks;
    let running = 0;
    let most = 0;
    const gates: (() => void)[] = [];
    const ids = Array.from({ length: 7 }, (_, i) => `665f1c2ab4a3e21f9c0d1f${(10 + i).toString(16)}`);
    chapterContent = {
      blocks: [
        blocks[0]!,
        ...ids.map((imageId, i) => ({
          id: `m${i}`,
          type: 'image',
          data: { file: { imageId }, width: 40, height: 30, alt: `Obr ${i}`, caption: '' },
        })),
        ...blocks.slice(1),
      ],
    } as typeof chapterContent;
    const previous = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'https://app');
      if (!ids.some((id) => url.pathname.endsWith(id))) return previous(input, init);
      running += 1;
      most = Math.max(most, running);
      await new Promise<void>((done) => gates.push(done));
      running -= 1;
      return new Response(new Blob([new Uint8Array(4)], { type: 'image/png' }), { status: 200 });
    });
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = () => 'blob:https://app/x';
    URL.revokeObjectURL = () => undefined;
    try {
      open();
      await screen.findByRole('img', { name: 'Obr 0' });
      comeNear(...ids.map((_, i) => `Obr ${i}`));
      await waitFor(() => expect(gates).toHaveLength(4));
      expect(most).toBe(4);
      // One finishes: the next one in line starts, never more than four at once.
      act(() => gates.shift()!());
      await waitFor(() => expect(gates).toHaveLength(4));
      expect(most).toBe(4);
      while (gates.length > 0) await act(async () => gates.shift()!());
      await waitFor(() => expect(screen.getAllByRole('img').filter((i) => i.tagName === 'IMG')).toHaveLength(7));
    } finally {
      Object.assign(URL, { createObjectURL, revokeObjectURL });
      fetchSpy.mockImplementation(previous);
    }
  });
});

describe('internal links (R59, CH-035)', () => {
  it('CH-035: a link to a model, quiz or chapter opens through the router, without a page load', async () => {
    chapterContent = {
      blocks: [
        chapter.content.blocks[0]!,
        { id: 'l1', type: 'paragraph', data: { text: 'Viz <a href="/models/m-1">model</a>.' } },
        ...chapter.content.blocks.slice(1),
      ],
    } as typeof chapterContent;
    open();
    const link = await screen.findByRole('link', { name: 'model' });
    expect(link.getAttribute('href')).toBe('/models/m-1');
    await userEvent.setup().click(link);
    expect(currentLocation()).toBe('/models/m-1');
  });
});

// #249, #255: "Předchozí / Další podkapitola" floats at the bottom once the progress bar is scrolled away, never over the
// model, and comes to rest in its place under the text.
describe('Předchozí / Další at the bottom of the screen (#249)', () => {
  const nav = () => screen.getByRole('navigation', { name: t('reader.nav.label') });
  const progressBar = () => progress().parentElement!;
  const model = () => screen.getByRole('region', { name: /Model/ });
  // jsdom has no matchMedia: the wide/narrow layout is given per test and removed after it.
  const setWide = (wide: boolean) =>
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: wide,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it('#249: static while the progress bar is on screen; floating once it is scrolled away; back when it returns', async () => {
    setWide(true);
    open('/chapters/c1?subchapter=s2');
    await screen.findByText('Tělo je prohnuté.');
    expect(nav().hasAttribute('data-floating')).toBe(false);
    seen(progressBar(), false);
    expect(nav().hasAttribute('data-floating')).toBe(true);
    seen(progressBar(), true);
    expect(nav().hasAttribute('data-floating')).toBe(false);
  });

  it('#999: below two columns the bar stays at the end of the subchapter; only a search floats it', async () => {
    setWide(false);
    open('/chapters/c1?subchapter=s3');
    await screen.findByText('model tibia');
    expect(nav().hasAttribute('data-floating')).toBe(false);
    // Nothing is watched for it: neither the progress bar nor the model.
    expect(observers.filter((o) => o.targets.has(progressBar()) || o.targets.has(model()))).toHaveLength(0);
  });

  it('#249: a model on screen does not stop it beside the text (it floats in the text column)', async () => {
    setWide(true);
    open('/chapters/c1?subchapter=s3');
    await screen.findByText('model tibia');
    seen(progressBar(), false);
    expect(nav().hasAttribute('data-floating')).toBe(true);
    // The model is not watched: whether it is on screen changes nothing.
    expect(observers.filter((o) => o.targets.has(model()))).toHaveLength(0);
  });

  it('#249, #247: the bar ends the text column (after the text, in its wrapper); the model is the other column', async () => {
    setWide(true);
    open('/chapters/c1?subchapter=s3');
    await screen.findByText('model tibia');
    const text = screen.getByRole('region', { name: t('reader.text', { title: 'Distální konec' }) });
    expect(nav().parentElement).toBe(text.parentElement);
    expect(text.compareDocumentPosition(nav()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(model().parentElement).toBe(text.parentElement!.parentElement);
  });

  it('#255: both links are in one row, "Další" always in the second column (also without "Předchozí")', async () => {
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    const links = within(nav()).getAllByRole('link');
    expect(links).toHaveLength(1);
    // The search status (empty, out of sight), the placeholder of "Předchozí" in the first column, the link.
    expect(nav().children).toHaveLength(3);
    expect(nav().lastElementChild).toBe(links[0]);
  });
});

describe('#392: the reading order is the visual order, also in one column', () => {
  const nav = () => screen.getByRole('navigation', { name: t('reader.nav.label') });
  const model = () => screen.getByRole('region', { name: /Model/ });
  const textOf = (title: string) => screen.getByRole('region', { name: t('reader.text', { title }) });
  const follows = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const setWide = (wide: boolean) =>
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: wide,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it('one column (narrow, 200 % zoom): the model, then the text and Předchozí / Další; Tab goes that way', async () => {
    setWide(false);
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    const text = textOf('Hlavice a krček');
    expect(follows(model(), text)).toBe(true);
    expect(follows(text, nav())).toBe(true);
    expect(nav().parentElement).toBe(text.parentElement);
    // The model comes before the heading; from the last focusable of the text, Tab goes on to "Další podkapitola".
    expect(follows(model(), screen.getByRole('heading', { level: 1 }))).toBe(true);
    (await within(shownText()).findByRole('button', { name: /velký chocholík/ })).focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(within(nav()).getByRole('link', { name: /Další podkapitola/ }));
  });

  it('two columns (wide): unchanged, the bar ends the text column and comes before the model', async () => {
    setWide(true);
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    const text = textOf('Hlavice a krček');
    expect(nav().parentElement).toBe(text.parentElement);
    expect(follows(text, nav())).toBe(true);
    expect(follows(nav(), model())).toBe(true);
  });

  it('the layout switches (zoom, resize) while a link of the bar has the focus: it keeps the focus in its new place', async () => {
    let wide = true;
    const listeners = new Set<() => void>();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        get matches() {
          return wide;
        },
        media: query,
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
      }),
    });
    const zoom = (to: boolean) =>
      act(() => {
        wide = to;
        for (const listener of listeners) listener();
      });
    open('/chapters/c1?subchapter=s2');
    await screen.findByText('model femur');
    within(nav())
      .getByRole('link', { name: /Další podkapitola/ })
      .focus();
    const canvas = screen.getByTestId('scene');
    zoom(false); // 200 %: one column, the model on top
    expect(follows(model(), textOf('Tělo kosti'))).toBe(true);
    // Moved, not made again: the scene keeps what it drew.
    expect(screen.getByTestId('scene')).toBe(canvas);
    expect(document.activeElement).toBe(within(nav()).getByRole('link', { name: /Další podkapitola/ }));
    within(nav())
      .getByRole('link', { name: /Předchozí podkapitola/ })
      .focus();
    zoom(true);
    expect(nav().parentElement).toBe(textOf('Tělo kosti').parentElement);
    expect(document.activeElement).toBe(within(nav()).getByRole('link', { name: /Předchozí podkapitola/ }));
    // Focus elsewhere: a switch does not take it to the bar.
    screen.getByTestId('scene').focus();
    zoom(false);
    expect(document.activeElement).toBe(screen.getByTestId('scene'));
  });

  it('a media query change that leaves the layout as it was remembers nothing: a later move to a step with a model keeps the focus where it is', async () => {
    const listeners = new Set<() => void>();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: false, // one column all along
        media: query,
        addEventListener: (_: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
      }),
    });
    // Only s3 has a model.
    chapterExtra = { mainModelId: null, subchapterModels: [{ headingBlockId: 's3', modelId: 'tibia' }] };
    open('/chapters/c1?subchapter=s2');
    await screen.findByText('Tělo je prohnuté.');
    within(nav())
      .getByRole('link', { name: /Předchozí podkapitola/ })
      .focus();
    act(() => {
      for (const listener of listeners) listener(); // a change event, still one column
    });
    const segment = within(progress()).getByRole('button', { name: '3. Distální konec' });
    await userEvent.click(segment);
    await screen.findByText('model tibia');
    expect(nav().contains(document.activeElement)).toBe(false);
    expect(document.activeElement).toBe(segment);
  });

  it('a subchapter without a model: the bar follows the text (one column and two)', async () => {
    chapterExtra = { mainModelId: null, modelIds: [], subchapterModels: [] };
    for (const wide of [false, true]) {
      setWide(wide);
      open('/chapters/c1?subchapter=s2');
      await screen.findByText('Tělo je prohnuté.');
      expect(screen.queryByRole('region', { name: /Model/ })).toBeNull();
      const text = textOf('Tělo kosti');
      expect(nav().parentElement).toBe(text.parentElement);
      expect(follows(text, nav())).toBe(true);
      cleanup();
    }
  });
});

describe('the reader’s small faults (#825)', () => {
  const nav = () => screen.getByRole('navigation', { name: t('reader.nav.label') });
  const button = (name: string) => screen.getByRole('button', { name });
  // jsdom has no layout: the window's width answers the media queries, and what is hidden has no boxes.
  let width = 1440;
  const listeners = new Map<string, Set<() => void>>();
  const hidden = new Set<Element>();
  // Restored one by one: the file's own spies (the clock) stay.
  let spies: { mockRestore: () => void }[] = [];
  const matches = (query: string) => {
    const [, op, rem] = /width (<|>=) (\d+)rem/.exec(query) ?? [];
    return op === '<' ? width < Number(rem) * 16 : op === '>=' && width >= Number(rem) * 16;
  };
  const resize = (to: number) =>
    act(() => {
      const before = [...listeners.keys()].map((query) => [query, matches(query)] as const);
      width = to;
      for (const [query, was] of before)
        if (matches(query) !== was) for (const listener of listeners.get(query)!) listener();
    });
  beforeEach(() => {
    listeners.clear();
    hidden.clear();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => {
        const set = listeners.get(query) ?? new Set();
        listeners.set(query, set);
        return {
          get matches() {
            return matches(query);
          },
          media: query,
          addEventListener: (_: string, listener: () => void) => set.add(listener),
          removeEventListener: (_: string, listener: () => void) => set.delete(listener),
        };
      },
    });
    spies = [
      vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
        return (hidden.has(this) ? [] : [{}]) as unknown as DOMRectList;
      }),
    ];
  });
  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    window.location.hash = '';
    spies.forEach((spy) => spy.mockRestore());
  });

  const openAt = async (to: number) => {
    width = to;
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
  };
  // As a browser does with a button the new layout does not have: it cannot be focused and it loses the keyboard.
  const hide = (element: HTMLElement) => {
    hidden.add(element);
    element.focus = () => {};
  };

  it.each([
    [1440, 390, 'reader.chapterText.hide'],
    [820, 390, 'reader.model.enlarge'],
  ] as const)(
    'on a phone (%i to %i) the keyboard goes from what enlarges the model to "Sbalit model"',
    async (from, to, key) => {
      await openAt(from);
      const lost = button(t(key));
      lost.focus();
      hide(lost);
      resize(to);
      await waitFor(() => expect(document.activeElement).toBe(button(t('reader.model.collapse'))));
    },
  );

  it('#864: narrower than 64rem (1440 to 820) the keyboard goes from the arrow to the model’s name', async () => {
    await openAt(1440);
    const arrow = button(t('reader.chapterText.hide'));
    arrow.focus();
    hide(arrow);
    resize(820);
    const name = screen.getByRole('heading', { level: 2, name: /Model/ });
    await waitFor(() => expect(document.activeElement).toBe(name));
  });

  it('#864: with the text hidden, a phone (1440 to 390) shows it and takes the keyboard to "Sbalit model"', async () => {
    await openAt(1440);
    const arrow = button(t('reader.chapterText.hide'));
    await userEvent.click(arrow);
    hide(arrow);
    resize(390);
    await waitFor(() => expect(document.activeElement).toBe(button(t('reader.model.collapse'))));
    expect(document.querySelector('[data-enlarged]')).toBeNull();
  });

  it.each([390, 820])('beside the text (%i to 1440) it goes from "Sbalit model" to the model’s name', async (from) => {
    await openAt(from);
    const lost = button(t('reader.model.collapse'));
    lost.focus();
    hide(lost);
    lost.blur(); // Chromium drops it by itself
    resize(1440);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: /Model/ })));
  });

  it('a button the person left does not take the keyboard with it', async () => {
    await openAt(820);
    const left = button(t('reader.model.collapse'));
    left.focus();
    left.blur();
    hide(left);
    resize(1440);
    expect(document.activeElement).toBe(document.body);
  });

  it('Tab to what lies under the floating bar brings it above the bar', async () => {
    await openAt(1440);
    const link = await within(shownText()).findByRole('button', { name: /velký chocholík/ });
    seen(progress().parentElement!, false);
    nav().style.position = 'sticky';
    const box = (top: number, bottom: number) => () => ({ top, bottom, height: bottom - top }) as DOMRect;
    vi.spyOn(nav(), 'getBoundingClientRect').mockImplementation(box(368, 552));
    vi.spyOn(link, 'getBoundingClientRect').mockImplementation(box(300, 420));
    const scrolled = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    spies.push(scrolled);
    act(() => link.focus());
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith({ top: 68, behavior: 'instant' }));
    // One taller than the room above the bar stays where the browser put it.
    scrolled.mockClear();
    vi.spyOn(link, 'getBoundingClientRect').mockImplementation(box(100, 600));
    act(() => link.blur());
    act(() => link.focus());
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('also when the bar only starts to float after the browser has scrolled to what has the keyboard', async () => {
    await openAt(1440);
    const link = await within(shownText()).findByRole('button', { name: /velký chocholík/ });
    nav().style.position = 'sticky';
    const box = (top: number, bottom: number) => () => ({ top, bottom, height: bottom - top }) as DOMRect;
    vi.spyOn(nav(), 'getBoundingClientRect').mockImplementation(box(368, 552));
    vi.spyOn(link, 'getBoundingClientRect').mockImplementation(box(448, 568));
    const scrolled = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    spies.push(scrolled);
    act(() => link.focus());
    expect(scrolled).not.toHaveBeenCalled();
    seen(progress().parentElement!, false);
    await waitFor(() => expect(scrolled).toHaveBeenCalledWith({ top: 216, behavior: 'instant' }));
  });

  it('a panel of the viewer: where the browser moves the page but not the text by as much, the text is put back', async () => {
    await openAt(390);
    const scene = screen.getByTestId('scene');
    const panel = document.createElement('button');
    panel.setAttribute('aria-expanded', 'false');
    scene.parentElement!.append(panel);
    const text = screen.getByRole('region', { name: /Hlavice/ }).parentElement!;
    let y = 2487;
    let top = -2089;
    spies.push(vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y));
    spies.push(vi.spyOn(text, 'getBoundingClientRect').mockImplementation(() => ({ top }) as DOMRect));
    const scrolled = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    spies.push(scrolled);
    const frames: FrameRequestCallback[] = [];
    const frame = () => frames.splice(0).forEach((run) => run(0));
    const click = (after: { y: number; top: number }) => {
      spies.push(vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => frames.push(run)));
      act(() => panel.click());
      ({ y, top } = after);
      frame();
      frame();
    };
    click({ y: 2815, top: -2047 });
    expect(scrolled).toHaveBeenCalledExactlyOnceWith({ top: 42, behavior: 'instant' });
    // The browser leaves the page: the panel pushes the text, as it should.
    scrolled.mockClear();
    click({ y: 2815, top: -1677 });
    // The browser keeps the text where it was.
    click({ y: 3185, top: -1677 });
    expect(scrolled).not.toHaveBeenCalled();
  });

  // The bar floating, and boxes for it and for a focused control of the text.
  const box = (top: number, bottom: number) => () => ({ top, bottom, height: bottom - top }) as DOMRect;
  const floatingBar = async (width: number) => {
    await openAt(width);
    const link = await within(shownText()).findByRole('button', { name: /velký chocholík/ });
    seen(progress().parentElement!, false);
    nav().style.position = 'sticky';
    vi.spyOn(nav(), 'getBoundingClientRect').mockImplementation(box(368, 552));
    const scrolled = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    spies.push(scrolled);
    return { link, scrolled };
  };

  it('what a pointer focuses stays where it is', async () => {
    const { link, scrolled } = await floatingBar(1440);
    vi.spyOn(link, 'getBoundingClientRect').mockImplementation(box(300, 420));
    const matches = link.matches.bind(link);
    link.matches = ((selector: string) => selector !== ':focus-visible' && matches(selector)) as Element['matches'];
    act(() => link.focus());
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('what would not fit between the stuck model and the bar stays where it is', async () => {
    // Below two columns the bar floats while a search is on.
    const user = userEvent.setup();
    await openAt(320);
    const link = await within(shownText()).findByRole('button', { name: /velký chocholík/ });
    await user.click(button(t('reader.toc.open')));
    await user.type(await screen.findByRole('searchbox'), 'chocholík');
    await user.click(await screen.findByRole('button', { name: t('reader.search.next') }));
    await waitFor(() => expect(nav().hasAttribute('data-floating')).toBe(true));
    nav().style.position = 'sticky';
    vi.spyOn(nav(), 'getBoundingClientRect').mockImplementation(box(368, 552));
    const scrolled = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    spies.push(scrolled);
    act(() => nav().focus());
    const model = screen.getByRole('region', { name: /Model/ });
    model.style.position = 'sticky';
    vi.spyOn(model, 'getBoundingClientRect').mockImplementation(box(0, 200));
    vi.spyOn(link, 'getBoundingClientRect').mockImplementation(box(200, 420));
    act(() => link.focus());
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('beside the text the model covers nothing of it', async () => {
    const { link, scrolled } = await floatingBar(1440);
    const model = screen.getByRole('region', { name: /Model/ });
    model.style.position = 'sticky';
    vi.spyOn(model, 'getBoundingClientRect').mockImplementation(box(0, 900));
    vi.spyOn(link, 'getBoundingClientRect').mockImplementation(box(300, 420));
    act(() => link.focus());
    await waitFor(() => expect(scrolled).toHaveBeenCalled());
  });

  it('a link of the bar itself moves nothing, nor does anything while the bar rests in its place', async () => {
    const { link, scrolled } = await floatingBar(1440);
    const own = within(nav()).getByRole('link', { name: /Další podkapitola/ });
    vi.spyOn(own, 'getBoundingClientRect').mockImplementation(box(377, 543));
    act(() => own.focus());
    nav().style.position = 'static';
    vi.spyOn(link, 'getBoundingClientRect').mockImplementation(box(300, 420));
    act(() => link.focus());
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('a bar that starts to float long after the focus is not that step’s any more', async () => {
    let now = 1000;
    spies.push(vi.spyOn(performance, 'now').mockImplementation(() => now));
    await openAt(1440);
    const link = await within(shownText()).findByRole('button', { name: /velký chocholík/ });
    nav().style.position = 'sticky';
    vi.spyOn(nav(), 'getBoundingClientRect').mockImplementation(box(368, 552));
    vi.spyOn(link, 'getBoundingClientRect').mockImplementation(box(448, 568));
    const scrolled = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    spies.push(scrolled);
    act(() => link.focus());
    now += 600;
    seen(progress().parentElement!, false);
    await waitFor(() => expect(nav().hasAttribute('data-floating')).toBe(true));
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('a lost button does not take the keyboard from where it has gone meanwhile', async () => {
    await openAt(820);
    const lost = button(t('reader.model.collapse'));
    lost.focus();
    hide(lost);
    lost.blur();
    const taken = screen.getByTestId('scene');
    taken.focus();
    resize(1440);
    expect(document.activeElement).toBe(taken);
  });

  it('a person who scrolls while the text is about to be put back keeps their place', async () => {
    await openAt(390);
    const panel = document.createElement('button');
    panel.setAttribute('aria-expanded', 'false');
    screen.getByTestId('scene').parentElement!.append(panel);
    const text = screen.getByRole('region', { name: /Hlavice/ }).parentElement!;
    let y = 2487;
    let top = -2089;
    spies.push(vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y));
    spies.push(vi.spyOn(text, 'getBoundingClientRect').mockImplementation(() => ({ top }) as DOMRect));
    const scrolled = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    spies.push(scrolled);
    for (const input of ['wheel', 'touchstart', 'keydown', 'pointerdown']) {
      const frames: FrameRequestCallback[] = [];
      const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((run) => frames.push(run));
      act(() => panel.click());
      window.dispatchEvent(new Event(input));
      [y, top] = [y + 328, top + 42];
      frames.splice(0).forEach((run) => run(0));
      frames.splice(0).forEach((run) => run(0));
      raf.mockRestore();
      expect(scrolled, input).not.toHaveBeenCalled();
    }
  });

  it('on a phone the keyboard leaves the model’s name, which is not seen, every time', async () => {
    await openAt(820);
    const enlarge = button(t('reader.model.enlarge'));
    const collapse = button(t('reader.model.collapse'));
    const focusOf = (element: HTMLElement) => element.focus.bind(element);
    const given = [focusOf(enlarge), focusOf(collapse)] as const;
    const show = (element: HTMLElement, focus: () => void) => {
      hidden.delete(element);
      element.focus = focus;
    };
    enlarge.focus();
    hide(enlarge);
    resize(390);
    await waitFor(() => expect(document.activeElement).toBe(collapse));
    show(enlarge, given[0]);
    hide(collapse);
    resize(1440);
    const name = screen.getByRole('heading', { level: 2, name: /Model/ });
    await waitFor(() => expect(document.activeElement).toBe(name));
    show(collapse, given[1]);
    hide(enlarge);
    resize(390);
    await waitFor(() => expect(document.activeElement).toBe(collapse));
  });

  it('the bar does not float where it and the cookie bar would leave under a third of the window', async () => {
    let height = 568;
    spies.push(vi.spyOn(window, 'innerHeight', 'get').mockImplementation(() => height));
    spies.push(vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => 184));
    await openAt(1440);
    seen(progress().parentElement!, false);
    expect(nav().hasAttribute('data-floating')).toBe(true);
    // The bar of the cookies comes: 568 - 184 - 240 leaves 144, under a third.
    act(() => void document.documentElement.style.setProperty('--mish-cookie-bar-height', '240px'));
    await waitFor(() => expect(nav().hasAttribute('data-floating')).toBe(false));
    act(() => void document.documentElement.style.removeProperty('--mish-cookie-bar-height'));
    await waitFor(() => expect(nav().hasAttribute('data-floating')).toBe(true));
    // A window too low for the bar alone.
    height = 270;
    act(() => void window.dispatchEvent(new Event('resize')));
    await waitFor(() => expect(nav().hasAttribute('data-floating')).toBe(false));
  });

  it.each(['#%', '#%E0%A4%A'])('a broken address (%s) still shows the chapter', async (hash) => {
    window.location.hash = hash;
    await openAt(1440);
    expect(screen.getByRole('heading', { level: 2, name: /Model/ })).toBeDefined();
  });

  it.each([
    ['#content-s1a', 's1', 'Kulovitá hlavice.'],
    ['#content-s3', 's3', 'hrboly.'],
  ])('an address with a section and no subchapter (%s) opens the subchapter that has it', async (hash, step, words) => {
    stored = { lastSubchapterId: 's2', readSubchapterIds: [] };
    window.location.hash = hash;
    const shown: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      shown.push(this.id);
    };
    open(`/chapters/c1${hash}`);
    expect(await screen.findByText(words, { exact: false })).toBeDefined();
    expect(currentLocation()).toBe(`/chapters/c1?subchapter=${step}${hash}`);
    await waitFor(() => expect(shown).toContain(hash.slice(1)));
  });

  it.each([
    ['#chapter-text', '#chapter-text'],
    // The router would decode it on the way (and fail).
    ['#%', ''],
  ])('the remembered subchapter keeps the address’s %s', async (hash, kept) => {
    stored = { lastSubchapterId: 's2', readSubchapterIds: [] };
    window.location.hash = hash;
    open(`/chapters/c1${hash}`);
    expect(await screen.findByText('Tělo je prohnuté.')).toBeDefined();
    expect(currentLocation()).toBe(`/chapters/c1?subchapter=s2${kept}`);
  });

  it('a page opened on a section’s address brings the section into view once it is there', async () => {
    const shown: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      shown.push(this.id);
    };
    window.location.hash = '#content-s1a';
    await openAt(1440);
    await waitFor(() => expect(shown).toEqual(['content-s1a']));
  });
});

describe('#392 CH-030: a jump past the end of a subchapter counts like scrolling to it; a focus alone does not', () => {
  // Only the "read" writes: how often "opened" goes out is the writer's business (R56, its own tests).
  const reads = () => puts.filter((p) => p.read).map((p) => p.subchapterId);
  const nav = () => screen.getByRole('navigation', { name: t('reader.nav.label') });
  const count = (read: number) => t('reader.progress.count', { read, total: 3 });

  it('the end below the screen, then at once above it (Tab to a model taller than the screen, End): read, once', async () => {
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    await vi.waitFor(() => expect(puts.length).toBeGreaterThan(0));
    clockSkew = 11_000;
    // A button once the viewer has reported the areas: the scene is there.
    await within(shownText()).findByRole('button', { name: /velký chocholík/ });
    pastEnd(0, false); // on opening: the end is below the screen
    expect(screen.getByText(count(0))).toBeTruthy();
    pastEnd(0, true); // the page jumped past it, it was never on screen
    expect(await screen.findByText(count(1))).toBeTruthy();
    await vi.waitFor(() => expect(reads()).toEqual(['s1']));
    expect(watchesEnd(0)).toBe(false); // read once: nothing watches its end any more
    expect(observers.find((o) => o.options?.rootMargin === PAST_END_MARGIN)).toBeTruthy();
  });

  it('an end already past when first seen (the step changed while the page was scrolled down) is not read; reached later, it is', async () => {
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    await userEvent.click(within(progress()).getByRole('button', { name: '3. Distální konec' }));
    await screen.findByText('model tibia');
    pastEnd(2, true);
    expect(screen.getByText(count(0))).toBeTruthy();
    pastEnd(2, false); // the move to its heading: the end is below the screen
    pastEnd(2, true);
    expect(await screen.findByText(count(1))).toBeTruthy();
    expect(within(progress()).getByRole('button', { name: '3. Distální konec (přečteno)' })).toBeTruthy();
    // The subchapters skipped through the progress bar are not read.
    expect(within(progress()).getByRole('button', { name: '1. Hlavice a krček' })).toBeTruthy();
    expect(within(progress()).getByRole('button', { name: '2. Tělo kosti' })).toBeTruthy();
  });

  /** Opens `s1` with the scene on its way; the returned function lets it come. */
  const openUnsettled = async () => {
    let release!: () => void;
    batchGate = new Promise((resolve) => (release = resolve));
    open('/chapters/c1?subchapter=s1');
    await screen.findByText(t('reader.model.loading'));
    await vi.waitFor(() => expect(puts.length).toBeGreaterThan(0));
    clockSkew = 11_000; // the next write is not held by the 10 s window
    return async () => {
      release();
      await screen.findByText('model femur');
    };
  };
  const toStep = (name: string) => userEvent.click(within(progress()).getByRole('button', { name }));
  /** What a new observation reports of an end still in sight, once the scene is there. */
  const stillInSight = () =>
    vi.waitFor(() => {
      reachEnd(0);
      expect(screen.getByText(count(1))).toBeTruthy();
    });
  const scrollTo = (y: number) => vi.stubGlobal('scrollY', y);
  const scrolledToEnd = () => {
    pastEnd(0, false); // below the screen on opening
    scrollTo(400);
    pastEnd(0, true);
    reachEnd(0);
  };
  afterEach(() => void scrollTo(0));

  /** The reader scrolls; the end then lies at `top` of the window. */
  const scrollWithEndAt = (top: number) => {
    const end = document.querySelector('[data-step-end="0"]')!;
    vi.spyOn(end, 'getBoundingClientRect').mockReturnValue({ top, bottom: top } as DOMRect);
    scrollTo(100);
    act(() => void window.dispatchEvent(new Event('scroll')));
  };

  it.each([
    ['still in sight after a scroll of the reader counts', 400, 1],
    ['moved below the window by the scroll does not count', 2000, 0],
  ])('an end in sight from the start, %s', async (_, top, read) => {
    await openUnsettled();
    reachEnd(0); // a short subchapter: in sight without scrolling
    scrollWithEndAt(top);
    await toStep('2. Tělo kosti');
    expect(await screen.findByText(count(read))).toBeTruthy();
  });

  it('an end a shrinking box brought into sight and took away again, with no scroll, is not read', async () => {
    const settle = await openUnsettled();
    pastEnd(0, false);
    pastEnd(0, true); // the box of the code on its way is shorter than the one before it
    reachEnd(0);
    pastEnd(0, false); // the scene took its room
    await toStep('2. Tělo kosti');
    await settle();
    expect(screen.getByText(count(0))).toBeTruthy();
    expect(reads()).toEqual([]);
  });

  it('an end in sight while the scene is on its way waits for it: its box may still move the end', async () => {
    const settle = await openUnsettled();
    reachEnd(0); // in sight, nothing scrolled
    expect(screen.getByText(count(0))).toBeTruthy();
    await settle();
    expect(screen.getByText(count(0))).toBeTruthy();
    await stillInSight();
  });

  it('an end only in sight before the scene took its room is not read, also when the reader leaves', async () => {
    await openUnsettled();
    reachEnd(0);
    pastEnd(0, true);
    await toStep('2. Tělo kosti');
    expect(screen.getByText(count(0))).toBeTruthy();
    expect(reads()).toEqual([]);
  });

  it('an end scrolled to counts when the reader leaves the subchapter before the scene came', async () => {
    await openUnsettled();
    scrolledToEnd();
    expect(screen.getByText(count(0))).toBeTruthy();
    await toStep('2. Tělo kosti');
    expect(await screen.findByText(count(1))).toBeTruthy();
    await vi.waitFor(() => expect(reads()).toEqual(['s1']));
  });

  it('… and when the reader leaves the page', async () => {
    await openUnsettled();
    scrolledToEnd();
    act(() => void window.dispatchEvent(new Event('pagehide')));
    await vi.waitFor(() => expect(reads()).toEqual(['s1']));
  });

  it('an end scrolled to counts when the scene comes, also scrolled away again', async () => {
    const settle = await openUnsettled();
    scrolledToEnd();
    pastEnd(0, false);
    await settle();
    expect(await screen.findByText(count(1))).toBeTruthy();
  });

  it('a scene that never comes does not keep the end from counting; each subchapter waits anew', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    try {
      await openUnsettled();
      await wait(SETTLE_LIMIT_MS);
      await toStep('2. Tělo kosti');
      reachEnd(1);
      expect(screen.getByText(count(0))).toBeTruthy();
      await wait(SETTLE_LIMIT_MS);
      reachEnd(1);
      expect(await screen.findByText(count(1))).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a keyboard focus past the end that scrolls nothing (the floating bar, a menu) reads nothing', async () => {
    open('/chapters/c1?subchapter=s1');
    await screen.findByText('model femur');
    // A button once the viewer has reported the areas (a render after "model femur", #494).
    (await within(shownText()).findByRole('button', { name: /velký chocholík/ })).focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(within(nav()).getByRole('link', { name: /Další podkapitola/ }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText(count(0))).toBeTruthy();
    expect(reads()).toEqual([]);
    expect(watchesEnd(0)).toBe(true);
  });
});

describe('#441 a successful "Zkusit znovu" of the models keeps the keyboard in the model block', () => {
  it('a retry pressed from the keyboard moves the focus to the heading of the model, not to the page', async () => {
    batchStatus = 503;
    open();
    expect(await screen.findByText(t('reader.model.error'), {}, { timeout: 8000 })).toBeTruthy();
    batchStatus = 200;
    screen.getByRole('button', { name: t('common.retry') }).focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText('model femur')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { level: 2, name: t('reader.model.title', { name: 'Stehenní kost' }) }),
    );
  });
});

describe('#638: a read in the background that fails keeps the open chapter', () => {
  const readAgain = async (status: number) => {
    const client = testQueryClient();
    open('/chapters/c1', client);
    await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
    chapterStatus = status;
    await act(async () => {
      await client.refetchQueries();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  };

  it.each([500, 503])('%s: the reading page stays', async (status) => {
    await readAgain(status);
    expect(screen.getByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: t('reader.error.title') })).toBeNull();
  });

  it.each([403, 404])('%s: the chapter is not there any more', async (status) => {
    await readAgain(status);
    await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeNull());
  });
});

describe('#638: a chapter once said to be gone stays gone until a read succeeds', () => {
  const openRead = async () => {
    const client = testQueryClient();
    open('/chapters/c1', client);
    await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
    const read = () =>
      act(async () => {
        await client.refetchQueries();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    const answer = async (status: number) => {
      chapterStatus = status;
      await read();
    };
    return { answer, read };
  };

  it.each([403, 404])(
    '%s, then an outage: nothing of it comes back; a later successful read shows it',
    async (status) => {
      const { answer, read } = await openRead();
      await answer(status);
      expect(screen.queryByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeNull();
      await answer(503);
      await read();
      expect(screen.queryByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeNull();
      await answer(200);
      expect(screen.queryByRole('heading', { level: 1, name: 'Stehenní kost' })).toBeTruthy();
    },
  );
});

describe('one way of counting subchapters (#999)', () => {
  it('names the introduction and counts the subchapters alone', async () => {
    chapterContent = { blocks: [p('p0', 'Úvod kapitoly.'), ...chapter.content.blocks] };
    open('/chapters/c1');
    await screen.findByText('Úvod kapitoly.');
    expect(within(progress()).getByRole('button', { name: t('reader.progress.intro') })).toBeTruthy();
    expect(within(progress()).getByRole('button', { name: '1. Hlavice a krček' })).toBeTruthy();
    expect(screen.queryByText(t('reader.progress.position', { current: 1, total: 4 }))).toBeNull();
    await userEvent.click(within(progress()).getByRole('button', { name: '2. Tělo kosti' }));
    expect(await screen.findByText(t('reader.progress.position', { current: 2, total: 3 }))).toBeTruthy();
  });
});
