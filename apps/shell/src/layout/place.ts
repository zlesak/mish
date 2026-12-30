import { browserStorage } from '@mish/auth';
import { RENDERED_LOCATION_ATTRIBUTE } from './renderedLocation';

/**
 * The place on the page, where the browser does not keep it: a loading page starts at the top, and a page that grows
 * after the reader was to be at a place of it is followed there (a section of the address, and the place the reader left
 * an entry of the history at: after a reload, Back and Forward).
 */

const goTo = (top: number) => window.scrollTo({ top, behavior: 'instant' });
/** Loading pages on screen (PageLoading.tsx). */
let loading = 0;
/** How often the application itself (a loading page, a page just shown) has sent the page to the top. */
let topped = 0;
/**
 * A page just shown starts at the top. It says so late, after its first frames where the browser is busy: it is not the
 * reader who has moved, and a place the page was already returned to is returned to again (#873).
 */
export function goToTop(): void {
  topped++;
  window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
}
/**
 * A loading page that comes after another page starts at the top, not at what is left of the old scroll: its message
 * and its reload are there (#762, #775). The first page of a document is left where the browser puts it. Returns what
 * the loading page calls when it goes: until then no place is returned to on it (#791).
 */
export function startAtTop(): () => void {
  if (document.documentElement.hasAttribute(RENDERED_LOCATION_ATTRIBUTE)) {
    goTo(0);
    topped++;
  }
  loading++;
  return () => void loading--;
}

/** The longest a page is followed: by then what was on its way has arrived. */
const FOLLOW_MS = 10_000;
/** What shows that the person has taken over the page. */
const TAKEN_OVER = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

const height = () => document.documentElement.scrollHeight;
/** More than a sub-pixel difference of the scroll position. */
const moved = (from: number) => Math.abs(window.scrollY - from) >= 2;
const visit = () => (window.history.state as { visit?: string } | null)?.visit;
/**
 * The state of a history entry with its mark of this visit. The router's number and the address do not say which visit
 * a noted place belongs to: they come again after Back and a new link, or with the address typed again (#791).
 */
const marked = (state: unknown, id = Math.random().toString(36).slice(2)) => ({ ...(state as object), visit: id });
/** The history entry on screen: its visit and its address. */
const entry = () => `${visit()} ${window.location.href}`;

/**
 * Calls `align` a frame from now and after every change of the size of the page or of `watched`, until the reader takes
 * over. Until `align` says it has put the page where it belongs, only an input says so (a wheel, a touch, a key, a
 * press): the browser scrolls a page on its way by itself (#791). From then on so does any scroll with no new height
 * that is not from `align`: a screen reader, "find", a scrollbar. It also ends on another entry of the history (the
 * application moved on) and after {@link FOLLOW_MS}. Returns what stops it.
 */
export function followPlace(align: () => boolean, watched: readonly Element[] = []): () => void {
  let sizes: ResizeObserver | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listening = new AbortController();
  const stop = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    sizes?.disconnect();
    listening.abort();
  };
  const followed = entry();
  let seen = topped;
  // Where `align` has left the page, once it was there.
  let left: { readonly top: number; readonly height: number } | undefined;
  const aligned = () => {
    if (entry() !== followed) return stop();
    seen = topped;
    left = align() ? { top: window.scrollY, height: height() } : undefined;
  };
  const scrolled = () => {
    // A loading page may come and go without a change of size: the page is at its top and nothing else says so.
    if (seen !== topped) return aligned();
    if (left && height() === left.height && moved(left.top)) stop();
  };
  // A frame later: after the focus and the scroll of a navigation inside the application.
  let frame = requestAnimationFrame(() => {
    aligned();
    if (listening.signal.aborted) return;
    if (typeof ResizeObserver !== 'undefined') {
      // A frame later: a scroll from within the observer's callback raises "ResizeObserver loop …" in WebKit.
      sizes = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(aligned);
      });
      for (const element of [document.body, ...watched]) sizes.observe(element);
    }
    timer = setTimeout(stop, FOLLOW_MS);
  });
  TAKEN_OVER.forEach((type) => window.addEventListener(type, stop, { passive: true, signal: listening.signal }));
  window.addEventListener('scroll', scrolled, { passive: true, signal: listening.signal });
  return stop;
}

const KEY = 'mish.place';
/** Where the reader was on the entries they left scrolled, the last one at the end: [entry, scrollY]. */
const placesLeft = () => JSON.parse(browserStorage('sessionStorage')?.getItem(KEY) ?? '[]') as [string, number][];
/** How many are kept: an older one is opened at the top. */
const KEPT = 50;

const restoreByBrowser = (mode: ScrollRestoration) => {
  window.history.scrollRestoration = mode;
};
/** Chromium restores the noted place late if told to before the document has loaded, over the reader's own. */
const restoreAgain = () => {
  if (document.readyState === 'complete') restoreByBrowser('auto');
  else window.addEventListener('load', () => setTimeout(restoreByBrowser, 0, 'auto'), { once: true });
};

/** The entry on screen: what {@link note} writes once it has been left. */
let here = '';
/** The router's number of it (`history.state.idx`): only a step Forward raises it. */
let number = 0;
const numbered = (): number => (window.history.state as { idx?: number } | null)?.idx ?? 0;
const arrived = () => {
  here = entry();
  number = numbered();
};
/** Where the entry on screen is still to go: until it is there. Kept for one that is left at its top before that. */
let pending: number | undefined;
let unfollow: (() => void) | undefined;
let early: AbortController | undefined;

/** Notes the place of the entry on screen, as it is left. */
function note(): boolean {
  // An address with a fragment has its own place, which the browser and the page find.
  if (here.includes('#')) return false;
  // The page of the entry is on the screen: the application has rendered it, no loading page stands for it, and it is
  // not the page before it that is still shown (the address is ahead of the page). A scroll of another page says
  // nothing about this entry.
  const shown = document.documentElement.getAttribute(RENDERED_LOCATION_ATTRIBUTE);
  const seen = !loading && here.endsWith(`${window.location.origin}${shown}`);
  try {
    const all = placesLeft();
    const noted = all.find(([at]) => at === here)?.[1];
    if (seen) {
      // Left at the top before it was back at its place (reloaded twice in a row, Back at once, its content still on
      // the way): it keeps what is noted.
      if (!window.scrollY && pending !== undefined) return false;
    } else if (shown === null || noted !== undefined) return false;
    // A page left before it was ever seen is opened at its top: the browser would give it the scroll of what was shown
    // in its stead.
    const places = all.filter(([at]) => at !== here);
    if (!seen || window.scrollY) places.push([here, seen ? window.scrollY : 0]);
    // Taken away first: where the storage is full, no old place is left to put over what the browser restores.
    window.sessionStorage.removeItem(KEY);
    window.sessionStorage.setItem(KEY, JSON.stringify(places.slice(-KEPT)));
    return true;
  } catch (error) {
    // No storage (private mode, blocked site data): the browser does what it can.
    console.warn('the place on the page was not saved', error);
    return false;
  }
}

/** A link to a fragment has left the entry: where from, it does not say (WebKit has scrolled by now). */
function forget(): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(placesLeft().filter(([at]) => at !== here)));
  } catch (error) {
    console.warn('the place on the page was not saved', error);
  }
}

function placeNoted(): number | undefined {
  try {
    return placesLeft().find(([at]) => at === here)?.[1];
  } catch (error) {
    console.warn('the place on the page was not read', error);
    return undefined;
  }
}

/**
 * Goes to the {@link pending} place as soon as the page is long enough. With `held` and no place (an address with a
 * fragment), only a loading page is kept at its top.
 */
function returnToPending(held?: boolean): () => void {
  unfollow?.();
  unfollow = undefined;
  const y = pending;
  if (y === undefined && !held) return () => undefined;
  unfollow = followPlace(() => {
    // A loading page stays at its top, where the browser may have put an earlier place of the entry (#791).
    if (loading) goTo(0);
    else if (y !== undefined && height() - window.innerHeight >= y) {
      pending = undefined;
      goTo(y);
      return true;
    }
    return false;
  });
  return unfollow;
}

/**
 * #772, #791: one rule for the place on a page. It is noted for the entry of the history that is left: by a link, by
 * Back or Forward, or with the document. An entry come to by Back or Forward, or in a document opened again, is returned
 * to its place once the page is long enough. Over the end of a document the browser is told not to restore: it would do
 * so on the pre-rendered markup, or on a page still short of its content. Called before the application renders (and
 * after `watchHistorySteps`: a step a leave guard refuses is not one), so that a reader who has scrolled or pressed by
 * then, or does before the page is there, is left alone. Returns what ends it.
 */
export function watchPlace(): () => void {
  const { history } = window;
  const listening = new AbortController();
  const { signal } = listening;
  const { pushState, replaceState } = history;
  history.pushState = (state, ...rest) => {
    note();
    // A new entry has no place to be returned to (a link followed before the application rendered).
    pending = undefined;
    // Also before the document has loaded: the new entry takes over the mode of the one left (#842).
    restoreByBrowser('auto');
    pushState.call(history, marked(state), ...rest);
    arrived();
  };
  history.replaceState = (state, ...rest) => {
    // An entry without a mark is one the browser made by itself (a link to a fragment, numbered by watchHistorySteps):
    // the one before it is left now, and the browser is left to return to it.
    if (!visit()) forget();
    replaceState.call(history, marked(state, visit()), ...rest);
    arrived();
  };
  if (!visit()) replaceState.call(history, marked(history.state), '');
  arrived();
  window.addEventListener(
    'popstate',
    () => {
      const [address] = window.location.href.split('#');
      // A fragment link nobody numbered is marked here.
      if (!visit()) history.replaceState(history.state, '');
      // Forward to a section of the page: WebKit has scrolled to it by now (#846).
      else if (numbered() > number && window.location.hash && here.endsWith(` ${address}`)) forget();
      else note();
      arrived();
      pending = placeNoted();
      returnToPending(!!window.location.hash);
    },
    { signal },
  );
  // The same ahead of a link to a fragment, whose entry the browser makes by itself.
  window.addEventListener(
    'click',
    (event) => (event.target as Element).closest?.('a[href*="#"]') && restoreByBrowser('auto'),
    { capture: true, signal },
  );
  window.addEventListener('pagehide', () => note() && restoreByBrowser('manual'), { signal });
  // A document kept, and shown again (the browser's Back from another site), has its place as it was.
  window.addEventListener('pageshow', (event) => event.persisted && restoreByBrowser('auto'), { signal });
  // Steps within the document are the browser's to restore too, once the document is there.
  restoreAgain();

  const [opened] = (window.performance.getEntriesByType?.('navigation') ?? []) as PerformanceNavigationTiming[];
  pending = opened?.type === 'reload' || opened?.type === 'back_forward' ? placeNoted() : undefined;
  const reading = (early = new AbortController());
  const taken = () => {
    pending = undefined;
    reading.abort();
  };
  // Neither at the top (where the document starts, and replacing the pre-rendered markup puts it) nor at the place
  // (where a browser that restored by itself has it): the reader has scrolled.
  const elsewhere = () => pending !== undefined && moved(0) && moved(pending);
  // page-init.js notes a press from before this script ran.
  if (document.documentElement.hasAttribute('data-pressed') || elsewhere()) taken();
  const options = { passive: true, signal: reading.signal };
  TAKEN_OVER.forEach((type) => window.addEventListener(type, taken, options));
  window.addEventListener('scroll', () => elsewhere() && taken(), options);
  return () => {
    listening.abort();
    reading.abort();
    unfollow?.();
    Object.assign(history, { pushState, replaceState });
  };
}

/** Once the application has rendered: the place of a document opened again. Returns what stops it. */
export function holdPlaceOverReload(): () => void {
  early?.abort();
  return returnToPending();
}
