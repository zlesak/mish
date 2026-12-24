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

/** A document left at `left` pixels and opened again as `type` at `url`. */
function reopen(left: number, type = 'reload', url = '/info') {
  window.history.replaceState({ idx: 3 }, '', '/info');
  const leaving = watchPlace();
  vi.stubGlobal('scrollY', left);
  window.dispatchEvent(new Event('pagehide'));
  leaving();
  vi.stubGlobal('scrollY', 0);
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
    window.dispatchEvent(new Event('pagehide'));
    expect(window.history.scrollRestoration).not.toBe('manual');
  });

  it.each(['wheel', 'touchstart', 'keydown', 'pointerdown'])('leaves a reader who has used %s', (input) => {
    start(1500);
    window.dispatchEvent(new Event(input));
    grow(3000);
    expect(scrollTo).not.toHaveBeenCalled();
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
