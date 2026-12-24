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
const TAKEN_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'popstate'] as const;

const height = () => document.documentElement.scrollHeight;
/** More than a sub-pixel difference of the scroll position. */
const moved = (from: number) => Math.abs(window.scrollY - from) >= 2;

/**
 * Calls `align` a frame from now and after every change of the size of the page or of `watched`, until the person takes
 * over: by an input, or by any scroll that is not from `align` (a drag of the scrollbar says nothing else). A scroll
 * that comes with a new height of the page is the browser holding its place, not the person. Returns what ends it;
 * `ended` is called when it ends.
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
    ended?.();
  };
  // Where the last alignment left the page.
  let left: { readonly top: number; readonly height: number } | undefined;
  const aligned = () => {
    align();
    left = { top: window.scrollY, height: height() };
  };
  const scrolled = () => {
    if (left && height() === left.height && moved(left.top)) stop();
  };
  // A frame later: after the focus and the scroll of a navigation inside the application.
  const frame = requestAnimationFrame(() => {
    aligned();
    if (typeof ResizeObserver !== 'undefined') {
      sizes = new ResizeObserver(aligned);
      for (const element of [document.body, ...watched]) sizes.observe(element);
    }
    timer = setTimeout(stop, FOLLOW_MS);
  });
  TAKEN_OVER.forEach((type) => window.addEventListener(type, stop, { passive: true, signal: listening.signal }));
  window.addEventListener('scroll', scrolled, { passive: true, signal: listening.signal });
  return stop;
}

const KEY = 'mish.place';
/** The history entry on screen: its number (the router's) and its address. */
const entry = () => `${(window.history.state as { idx?: number } | null)?.idx} ${window.location.href}`;

const restoreByBrowser = (mode: ScrollRestoration) => {
  window.history.scrollRestoration = mode;
};

/** Where the reader of a document opened again was, until they have scrolled themselves. */
let reopened: number | undefined;
let early: AbortController | undefined;

function placeLeft(): number | undefined {
  if (window.location.hash) return undefined;
  const [opened] = (window.performance.getEntriesByType?.('navigation') ?? []) as PerformanceNavigationTiming[];
  if (opened?.type !== 'reload' && opened?.type !== 'back_forward') return undefined;
  try {
    const [at, y] = JSON.parse(window.sessionStorage.getItem(KEY) ?? '[]') as [string?, number?];
    return at === entry() && y ? y : undefined;
  } catch (error) {
    // No storage (private mode, blocked site data): the browser does what it can.
    console.warn('the place on the page was not read', error);
    return undefined;
  }
}

/**
 * #772: notes the place of the page when the document is left, for the entry it is left at, and tells the browser not to
 * restore it: it would do so on the pre-rendered markup, or on a page still short of its content. Reads the place of a
 * document opened again. Called before the application renders, so that a reader who scrolls before that is left alone.
 * Returns what ends it.
 */
export function watchPlace(): () => void {
  const listening = new AbortController();
  const { signal } = listening;
  window.addEventListener(
    'pagehide',
    () => {
      // An address with a fragment has its own place, which the browser and the page find.
      if (window.location.hash || !window.scrollY) return;
      try {
        window.sessionStorage.setItem(KEY, JSON.stringify([entry(), window.scrollY]));
        restoreByBrowser('manual');
      } catch (error) {
        // No storage (private mode, blocked site data): the browser does what it can.
        console.warn('the place on the page was not saved', error);
      }
    },
    { signal },
  );
  // A document kept, and shown again (the browser's Back from another site), has its place as it was.
  window.addEventListener('pageshow', (event) => event.persisted && restoreByBrowser('auto'), { signal });
  reopened = placeLeft();
  early = new AbortController();
  // Steps within the document are restored by the browser: from here on, unless the place is still to be found.
  const taken = () => {
    reopened = undefined;
    restoreByBrowser('auto');
    early?.abort();
  };
  if (reopened === undefined) restoreByBrowser('auto');
  const options = { passive: true, signal: early.signal };
  TAKEN_OVER.forEach((type) => window.addEventListener(type, taken, options));
  // Not the top, where replacing the pre-rendered markup puts the page.
  window.addEventListener('scroll', () => window.scrollY > 0 && taken(), options);
  return () => {
    listening.abort();
    early?.abort();
  };
}

/**
 * #772: once the application has rendered, goes back to that place as soon as the page is long enough. Returns what
 * ends it.
 */
export function holdPlaceOverReload(): () => void {
  early?.abort();
  const y = reopened;
  if (y === undefined) return () => undefined;
  return followPlace(
    () => {
      if (height() - window.innerHeight >= y) goToPlace({ x: 0, y });
    },
    [],
    () => restoreByBrowser('auto'),
  );
}
