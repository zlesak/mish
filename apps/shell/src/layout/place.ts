import { RENDERED_LOCATION_ATTRIBUTE } from './renderedLocation';

/**
 * The place on the page, where the browser does not keep it: a loading page starts at the top, a page covered by one is
 * returned to where it was left (SlowStep), and a page that grows after the reader was to be at a place of it is
 * followed there (a section of the address, a reload).
 */

export interface Place {
  x: number;
  y: number;
}

export const currentPlace = (): Place => ({ x: window.scrollX, y: window.scrollY });

export const goToPlace = ({ x, y }: Place): void => window.scrollTo({ top: y, left: x, behavior: 'instant' });

/**
 * A loading page that comes after another page starts at the top, not at what is left of the old scroll: its message
 * and its reload are there (#762, #775). The first page of a document is left where the browser puts it.
 */
export function startAtTop(): void {
  if (document.documentElement.hasAttribute(RENDERED_LOCATION_ATTRIBUTE))
    window.scrollTo({ top: 0, behavior: 'instant' });
}

/** The longest a page is followed: by then what was on its way has arrived. */
const FOLLOW_MS = 10_000;
/** What shows that the person has taken over the page. */
const TAKEN_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

const height = () => document.documentElement.scrollHeight;
/** More than a sub-pixel difference of the scroll position. */
const moved = (from: number) => Math.abs(window.scrollY - from) >= 2;
/** The history entry on screen: its number (the router's) and its address. */
const entry = () => `${(window.history.state as { idx?: number } | null)?.idx} ${window.location.href}`;

/**
 * Calls `align` a frame from now and after every change of the size of the page or of `watched`, until the person takes
 * over: by an input, or by any scroll that is not from `align` (a drag of the scrollbar says nothing else). A scroll
 * that comes with a new height of the page is the browser holding its place, not the person. It also ends on another
 * entry of the history (the application moved on) and after {@link FOLLOW_MS}; `ended` is called for each of these.
 * Returns what stops it.
 */
export function followPlace(align: () => void, watched: readonly Element[] = [], ended?: () => void): () => void {
  let sizes: ResizeObserver | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listening = new AbortController();
  const stop = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    sizes?.disconnect();
    listening.abort();
  };
  const end = () => {
    stop();
    ended?.();
  };
  const followed = entry();
  // Where the last alignment left the page.
  let left: { readonly top: number; readonly height: number } | undefined;
  const aligned = () => {
    if (entry() !== followed) return end();
    align();
    left = { top: window.scrollY, height: height() };
  };
  const scrolled = () => {
    if (entry() !== followed || (left && height() === left.height && moved(left.top))) end();
  };
  // A frame later: after the focus and the scroll of a navigation inside the application.
  const frame = requestAnimationFrame(() => {
    aligned();
    if (listening.signal.aborted) return;
    if (typeof ResizeObserver !== 'undefined') {
      sizes = new ResizeObserver(aligned);
      for (const element of [document.body, ...watched]) sizes.observe(element);
    }
    timer = setTimeout(end, FOLLOW_MS);
  });
  TAKEN_OVER.forEach((type) => window.addEventListener(type, end, { passive: true, signal: listening.signal }));
  window.addEventListener('scroll', scrolled, { passive: true, signal: listening.signal });
  return stop;
}

const KEY = 'mish.place';
/** Where the reader was on the entries they left scrolled, the last one at the end: [entry, scrollY]. */
const placesLeft = () => JSON.parse(window.sessionStorage.getItem(KEY) ?? '[]') as [string, number][];
/** How many are kept: an older one is reopened at the top. */
const KEPT = 50;

const restoreByBrowser = (mode: ScrollRestoration) => {
  window.history.scrollRestoration = mode;
};
/** Chromium restores the noted place late if told to before the document has loaded, over the reader's own. */
const restoreAgain = () => {
  if (document.readyState === 'complete') restoreByBrowser('auto');
  else window.addEventListener('load', () => setTimeout(restoreByBrowser, 0, 'auto'), { once: true });
};

/** Where a document opened again is still to go: until it is there, or the reader has taken over. */
let pending: number | undefined;
let early: AbortController | undefined;

function placeLeft(): number | undefined {
  const [opened] = (window.performance.getEntriesByType?.('navigation') ?? []) as PerformanceNavigationTiming[];
  if (opened?.type !== 'reload' && opened?.type !== 'back_forward') return undefined;
  try {
    return placesLeft().find(([at]) => at === entry())?.[1];
  } catch (error) {
    // No storage (private mode, blocked site data): the browser does what it can.
    console.warn('the place on the page was not read', error);
    return undefined;
  }
}

function notePlace(): void {
  // An address with a fragment has its own place, which the browser and the page find. A document left at the top
  // before it was back at its place (reloaded twice in a row) keeps what is noted.
  if (window.location.hash || (!window.scrollY && pending !== undefined)) return;
  try {
    const places = placesLeft().filter(([at]) => at !== entry());
    if (window.scrollY) places.push([entry(), window.scrollY]);
    window.sessionStorage.setItem(KEY, JSON.stringify(places.slice(-KEPT)));
    // At the top too: WebKit would put an earlier position of the entry back on the loading page.
    restoreByBrowser('manual');
  } catch (error) {
    // No storage (private mode, blocked site data): the browser does what it can.
    console.warn('the place on the page was not saved', error);
  }
}

/**
 * #772: notes the place of the page when the document is left, for the entry it is left at, and tells the browser not to
 * restore it: it would do so on the pre-rendered markup, or on a page still short of its content. Reads the place of a
 * document opened again. Called before the application renders, so that a reader who has scrolled by then, or does
 * before the page is there, is left alone. Returns what ends it.
 */
export function watchPlace(): () => void {
  const listening = new AbortController();
  const { signal } = listening;
  window.addEventListener('pagehide', notePlace, { signal });
  // A document kept, and shown again (the browser's Back from another site), has its place as it was.
  window.addEventListener('pageshow', (event) => event.persisted && restoreByBrowser('auto'), { signal });
  pending = placeLeft();
  early = new AbortController();
  // Steps within the document are restored by the browser: from here on, unless the place is still to be found.
  const taken = () => {
    pending = undefined;
    restoreAgain();
    early?.abort();
  };
  // Neither at the top (where the document starts, and replacing the pre-rendered markup puts it) nor at the place
  // (where a browser that restored by itself has it): the reader has scrolled.
  const elsewhere = () => pending !== undefined && moved(0) && moved(pending);
  if (pending === undefined || elsewhere()) taken();
  const options = { passive: true, signal: early.signal };
  TAKEN_OVER.forEach((type) => window.addEventListener(type, taken, options));
  window.addEventListener('scroll', () => elsewhere() && taken(), options);
  return () => {
    listening.abort();
    early?.abort();
  };
}

/**
 * #772: once the application has rendered, goes back to that place as soon as the page is long enough. Returns what
 * stops it.
 */
export function holdPlaceOverReload(): () => void {
  early?.abort();
  const y = pending;
  if (y === undefined) return () => undefined;
  const done = () => {
    pending = undefined;
    restoreAgain();
  };
  return followPlace(
    () => {
      if (height() - window.innerHeight < y) return;
      pending = undefined;
      goToPlace({ x: 0, y });
    },
    [],
    done,
  );
}
