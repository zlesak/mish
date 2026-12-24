// @vitest-environment jsdom
// #772: a reload keeps the reader's place. WebKit restores it on the pre-rendered markup, which the application then
// replaces, and a page whose content is loaded after the start is too short for it in every browser.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { holdPlaceOverReload, watchPlace } from '../../src/layout/place';

let height = 600;
let resized: (() => void)[] = [];
const scrollTo = vi.fn(({ top }: ScrollToOptions) => vi.stubGlobal('scrollY', top));
const grow = (to: number) => {
  height = to;
  resized.forEach((run) => run());
};
const scrolled = (to: number) => {
  vi.stubGlobal('scrollY', to);
  window.dispatchEvent(new Event('scroll'));
};

/** A document left at `left` pixels and opened again as `type` at `url`, then `at` pixels by the time it starts. */
function reopen(left: number, type = 'reload', url = '/info', at = 0) {
  window.history.replaceState({ idx: 3 }, '', '/info');
  const leaving = watchPlace();
  vi.stubGlobal('scrollY', left);
  window.dispatchEvent(new Event('pagehide'));
  leaving();
  vi.stubGlobal('scrollY', at);
  window.history.replaceState({ idx: 3 }, '', url);
  vi.spyOn(window.performance, 'getEntriesByType').mockReturnValue([{ type } as PerformanceNavigationTiming]);
  return watchPlace();
}

describe('the place on the page over a reload', () => {
  let stop: (() => void)[] = [];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    height = 600;
    resized = [];
    stop = [];
    sessionStorage.clear();
    scrollTo.mockClear();
    vi.stubGlobal('scrollTo', scrollTo);
    vi.stubGlobal('innerHeight', 600);
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(() => height);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly run: () => void) {}
        observe() {
          resized.push(this.run);
        }
        disconnect() {
          resized = resized.filter((run) => run !== this.run);
        }
      },
    );
  });
  afterEach(() => {
    stop.forEach((run) => run());
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const start = (...args: Parameters<typeof reopen>) => {
    stop.push(reopen(...args));
    stop.push(holdPlaceOverReload());
    vi.advanceTimersByTime(50);
  };

  it('goes back to it once the page is long enough, and again after a part of it was replaced', () => {
    start(1500);
    expect(scrollTo).not.toHaveBeenCalled();
    grow(3000);
    expect(window.scrollY).toBe(1500);
    // The pre-rendered markup replaced: short for a moment, at the top.
    height = 600;
    scrolled(0);
    grow(3000);
    expect(window.scrollY).toBe(1500);
  });

  it('keeps the browser from restoring that place itself, until the following ends', () => {
    stop.push(reopen(1500));
    window.history.scrollRestoration = 'manual';
    stop.push(holdPlaceOverReload());
    vi.advanceTimersByTime(50);
    grow(3000);
    expect(window.history.scrollRestoration).toBe('manual');
    window.dispatchEvent(new Event('pointerdown'));
    expect(window.history.scrollRestoration).toBe('auto');
  });

  it('tells the browser not to restore on the next load, and to restore again where there is nothing to follow', () => {
    stop.push(watchPlace());
    vi.stubGlobal('scrollY', 700);
    window.dispatchEvent(new Event('pagehide'));
    expect(window.history.scrollRestoration).toBe('manual');
    vi.stubGlobal('scrollY', 0);
    stop.push(watchPlace());
    expect(window.history.scrollRestoration).toBe('auto');
  });

  it('leaves the restoring of an address with a fragment to the browser', () => {
    window.history.replaceState({ idx: 3 }, '', '/info#cookies');
    stop.push(watchPlace());
    vi.stubGlobal('scrollY', 700);
    window.dispatchEvent(new Event('pagehide'));
    expect(window.history.scrollRestoration).not.toBe('manual');
    expect(sessionStorage.getItem('mish.place')).toBeNull();
  });

  it.each(['wheel', 'touchstart', 'keydown', 'pointerdown'])('leaves a reader who has used %s', (input) => {
    start(1500);
    window.dispatchEvent(new Event(input));
    grow(3000);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('leaves a reader who had scrolled before the script ran', () => {
    height = 3000;
    start(1500, 'reload', '/info', 250);
    grow(3200);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(window.history.scrollRestoration).toBe('auto');
  });

  // A browser may have restored it by itself; a zoomed page is a fraction off the top.
  it.each([1500, 1.5])('goes on for a document %s pixels down when the script runs', (at) => {
    start(1500, 'reload', '/info', at);
    grow(3000);
    expect(window.scrollY).toBe(1500);
  });

  it('keeps the place of a document reloaded again before it was back there', () => {
    stop.push(reopen(1500));
    window.dispatchEvent(new Event('pagehide'));
    stop.push(watchPlace());
    stop.push(holdPlaceOverReload());
    vi.advanceTimersByTime(50);
    grow(3000);
    expect(window.scrollY).toBe(1500);
  });

  it.each([
    ['once it was back there', () => undefined],
    ['by a reader who has taken over', () => window.dispatchEvent(new Event('wheel'))],
  ])('forgets the place of a document left at the top %s', (_, before) => {
    stop.push(reopen(1500));
    stop.push(holdPlaceOverReload());
    before();
    vi.advanceTimersByTime(50);
    grow(3000);
    vi.stubGlobal('scrollY', 0);
    window.dispatchEvent(new Event('pagehide'));
    // WebKit would otherwise put an earlier position of the entry back.
    expect(window.history.scrollRestoration).toBe('manual');
    // That document is gone.
    stop.splice(0).forEach((run) => run());
    scrollTo.mockClear();
    stop.push(watchPlace());
    stop.push(holdPlaceOverReload());
    vi.advanceTimersByTime(50);
    grow(3200);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('keeps the places of several entries, the last fifty', () => {
    const leave = (idx: number) => {
      window.history.replaceState({ idx }, '', '/info');
      stop.push(watchPlace());
      vi.stubGlobal('scrollY', 100 + idx);
      window.dispatchEvent(new Event('pagehide'));
      stop.pop()!();
    };
    for (let idx = 0; idx <= 50; idx++) leave(idx);
    const kept = (JSON.parse(sessionStorage.getItem('mish.place')!) as [string, number][]).map(([, y]) => y);
    expect(kept).toHaveLength(50);
    expect([kept[0], kept.at(-1)]).toEqual([101, 150]);
  });

  // Chromium would restore the noted place then, over where the reader is.
  it('has the browser restore again only once the document has loaded', () => {
    const state = vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive');
    stop.push(reopen(1500, 'reload', '/info', 250));
    vi.advanceTimersByTime(50);
    expect(window.history.scrollRestoration).toBe('manual');
    window.dispatchEvent(new Event('load'));
    vi.advanceTimersByTime(1);
    expect(window.history.scrollRestoration).toBe('auto');
    state.mockRestore();
  });

  it('stops following once the application is on another entry', () => {
    start(500);
    grow(3000);
    window.history.pushState({ idx: 4 }, '', '/');
    vi.stubGlobal('scrollY', 0);
    grow(4000);
    expect(window.scrollY).toBe(0);
    expect(window.history.scrollRestoration).toBe('auto');
  });

  // The application moved on in the frame before the following began: it is not to begin, nor to come back with Back.
  it('does not follow an entry left before the first frame', () => {
    height = 3000;
    stop.push(reopen(500));
    stop.push(holdPlaceOverReload());
    window.history.pushState({ idx: 4 }, '', '/');
    vi.advanceTimersByTime(50);
    window.history.replaceState({ idx: 3 }, '', '/info');
    grow(3200);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(resized).toEqual([]);
  });

  it('has the browser restore again in a document that was kept and is shown again', () => {
    stop.push(watchPlace());
    vi.stubGlobal('scrollY', 700);
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(window.history.scrollRestoration).toBe('auto');
  });

  it('leaves a reader who scrolled before the application started', () => {
    stop.push(reopen(1500));
    height = 3000;
    scrolled(200);
    stop.push(holdPlaceOverReload());
    vi.advanceTimersByTime(50);
    grow(3200);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('leaves a reader who drags the scrollbar after it', () => {
    start(1500);
    grow(3000);
    scrolled(900);
    grow(3200);
    expect(window.scrollY).toBe(900);
  });

  it('gives up after ten seconds', () => {
    start(1500);
    vi.advanceTimersByTime(10_000);
    grow(3000);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it.each([
    ['a link to the address', 'navigate', '/info'],
    ['an address with a fragment', 'reload', '/info#cookies'],
    ['another address', 'reload', '/profile'],
  ])('does nothing for %s', (_, type, url) => {
    height = 3000;
    start(1500, type, url);
    grow(3200);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
