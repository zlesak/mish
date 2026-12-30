// @vitest-environment jsdom
// #772: a reload keeps the reader's place. WebKit restores it on the pre-rendered markup, which the application then
// replaces, and a page whose content is loaded after the start is too short for it in every browser.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { goToTop, holdPlaceOverReload, startAtTop, watchPlace } from '../../src/layout/place';

let height = 600;
let resized: (() => void)[] = [];
/** The location the application has committed; `null` before it has rendered. */
let rendered: string | null | undefined;
const scrollTo = vi.fn(({ top }: ScrollToOptions) => vi.stubGlobal('scrollY', top));
const grow = (to: number) => {
  height = to;
  resized.forEach((run) => run());
  // The page is followed a frame after its size has changed.
  vi.advanceTimersByTime(16);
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
  // A reload keeps the state of the entry.
  window.history.replaceState(window.history.state, '', url);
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
    // The page of the address is the one on screen, unless a test says otherwise (`rendered`).
    rendered = undefined;
    const attribute = document.documentElement.getAttribute.bind(document.documentElement);
    vi.spyOn(document.documentElement, 'getAttribute').mockImplementation((name) =>
      name === 'data-rendered-location'
        ? rendered === undefined
          ? window.location.pathname + window.location.search
          : rendered
        : attribute(name),
    );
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
    // The last first: each gives back the history methods it took.
    stop.reverse().forEach((run) => run());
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

  it('tells the browser not to restore over the end of a document, and to restore steps within one', () => {
    stop.push(watchPlace());
    vi.stubGlobal('scrollY', 700);
    window.dispatchEvent(new Event('pagehide'));
    expect(window.history.scrollRestoration).toBe('manual');
    stop.push(watchPlace());
    expect(window.history.scrollRestoration).toBe('auto');
  });

  describe('#791: the place of every entry that is left', () => {
    /** The states of the entries, which the browser keeps with them. */
    const states = new Map<number, unknown>();
    const keep = () => states.set((window.history.state as { idx: number }).idx, window.history.state);
    afterEach(() => states.clear());
    /** The router's link to a new entry. */
    const push = (idx: number, url: string) => {
      keep();
      window.history.pushState({ idx }, '', url);
    };
    /** Back or Forward: the browser has changed the address and says so. */
    const step = (idx: number, url: string) => {
      // The page of the entry before is still on the screen when the application hears of the step.
      const said = rendered;
      rendered ??= window.location.pathname + window.location.search;
      keep();
      History.prototype.replaceState.call(window.history, states.get(idx) ?? { idx, visit: `before-${idx}` }, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
      rendered = said;
    };
    const open = () => {
      stop.push(watchPlace());
      stop.push(holdPlaceOverReload());
      height = 3000;
    };

    it('is returned to by Back and by Forward', () => {
      window.history.replaceState({ idx: 0 }, '', '/chapters');
      open();
      vi.stubGlobal('scrollY', 300);
      push(1, '/courses');
      vi.stubGlobal('scrollY', 400);
      step(0, '/chapters');
      vi.advanceTimersByTime(50);
      expect(window.scrollY).toBe(300);
      step(1, '/courses');
      vi.advanceTimersByTime(50);
      expect(window.scrollY).toBe(400);
    });

    it('is returned to once the page of the entry has its content', () => {
      window.history.replaceState({ idx: 0 }, '', '/chapters');
      open();
      vi.stubGlobal('scrollY', 300);
      push(1, '/courses');
      height = 600;
      vi.stubGlobal('scrollY', 0);
      step(0, '/chapters');
      vi.advanceTimersByTime(50);
      expect(scrollTo).not.toHaveBeenCalled();
      grow(3000);
      expect(window.scrollY).toBe(300);
    });

    it('of an entry a reload was at is kept for Back and Forward before it was back there', () => {
      start(400);
      vi.stubGlobal('scrollY', 0);
      step(0, '/chapters');
      height = 3000;
      step(3, '/info');
      vi.advanceTimersByTime(50);
      expect(window.scrollY).toBe(400);
    });

    it('is not returned to on a loading page, which stays at its top', () => {
      window.history.replaceState({ idx: 0 }, '', '/chapters');
      open();
      vi.stubGlobal('scrollY', 200);
      push(1, '/courses');
      // The browser puts the old place on the loading page.
      step(0, '/chapters');
      const shown = startAtTop();
      vi.stubGlobal('scrollY', 200);
      vi.advanceTimersByTime(50);
      expect(window.scrollY).toBe(0);
      shown();
      grow(3000);
      expect(window.scrollY).toBe(200);
    });

    // A second loading page (the part's own) scrolls to the top after the place was reached once.
    it('is returned to again after a loading page that came in between', () => {
      window.history.replaceState({ idx: 0 }, '', '/chapters');
      open();
      vi.stubGlobal('scrollY', 300);
      push(1, '/courses');
      step(0, '/chapters');
      vi.advanceTimersByTime(50);
      document.documentElement.setAttribute('data-rendered-location', '/chapters');
      // It is gone again before the browser says it has scrolled, and the page is as high as before.
      startAtTop()();
      window.dispatchEvent(new Event('scroll'));
      document.documentElement.removeAttribute('data-rendered-location');
      expect(window.scrollY).toBe(300);
    });

    it('leaves a new entry that was pushed before the application rendered', () => {
      stop.push(reopen(400));
      push(4, '/courses');
      stop.push(holdPlaceOverReload());
      height = 3000;
      vi.advanceTimersByTime(50);
      grow(3200);
      expect(scrollTo).not.toHaveBeenCalled();
    });

    const places = () => JSON.parse(sessionStorage.getItem('mish.place') ?? '[]') as [string, number][];

    it.each([
      ['before the application has rendered', () => (rendered = null)],
      ['while the page before is still shown', () => (rendered = '/chapters')],
      ['while a loading page is up', () => void stop.push(startAtTop())],
    ])('keeps what is noted for an entry left %s', (_, away) => {
      window.history.replaceState({ idx: 0 }, '', '/chapters');
      open();
      vi.stubGlobal('scrollY', 300);
      push(1, '/courses');
      vi.stubGlobal('scrollY', 400);
      step(0, '/chapters');
      step(1, '/courses');
      const before = places();
      away();
      vi.stubGlobal('scrollY', 900);
      push(2, '/quizzes');
      expect(places()).toEqual(before);
    });

    // The pre-rendered markup, scrolled and left: the browser restores that itself.
    it('notes nothing before the application has rendered', () => {
      rendered = null;
      stop.push(watchPlace());
      vi.stubGlobal('scrollY', 900);
      window.dispatchEvent(new Event('pagehide'));
      expect(places()).toEqual([]);
      expect(window.history.scrollRestoration).toBe('auto');
    });

    // The browser would give it the scroll of what was shown in its stead.
    it('opens an entry left before its page was seen at the top', () => {
      window.history.replaceState({ idx: 0 }, '', '/chapters');
      open();
      vi.stubGlobal('scrollY', 300);
      push(1, '/courses');
      rendered = '/chapters';
      step(0, '/chapters');
      rendered = undefined;
      vi.advanceTimersByTime(50);
      step(1, '/courses');
      vi.stubGlobal('scrollY', 900);
      vi.advanceTimersByTime(50);
      expect(window.scrollY).toBe(0);
    });

    it('keeps the place of an entry left at the top of a page too short to show it', () => {
      start(400);
      // Its content is on the way, and a key has said the reader is there.
      window.dispatchEvent(new Event('keydown'));
      height = 800;
      vi.stubGlobal('scrollY', 0);
      step(0, '/chapters');
      expect(places()).toEqual([[expect.stringMatching(/\/info$/), 400]]);
    });

    it('forgets the place of an entry left at the top of a page long enough to show it', () => {
      start(400);
      grow(3000);
      vi.stubGlobal('scrollY', 0);
      step(0, '/chapters');
      expect(places()).toEqual([]);
    });

    it('keeps no old place where the storage takes no more', () => {
      window.history.replaceState({ idx: 0 }, '', '/chapters');
      open();
      vi.stubGlobal('scrollY', 300);
      push(1, '/courses');
      step(0, '/chapters');
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.stubGlobal('scrollY', 900);
      push(1, '/courses');
      expect(places()).toEqual([]);
    });

    /** A link to a fragment: an entry of the browser's own, without a state. */
    const fragment = (url: string) => {
      keep();
      History.prototype.pushState.call(window.history, null, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    };

    // WebKit has scrolled to the fragment before it says so.
    it('does not note the scroll of a section for the entry left by Forward to it (#846)', () => {
      window.history.replaceState({ idx: 0 }, '', '/info');
      open();
      fragment('/info#cookies');
      step(0, '/info');
      // WebKit has scrolled to the section by the time it says it went there.
      vi.stubGlobal('scrollY', 1043);
      step(1, '/info#cookies');
      expect(places()).toEqual([]);
    });

    it.each([
      ['Back from a page to a section of it', '/info#cookies', '/info', false],
      ['Back from a page to a section of another one', '/courses#list', '/info', false],
      ['Forward from a page to a section of another one', '/info', '/courses#list', true],
      ['Forward between two entries of one address', '/info', '/info', true],
    ])('notes the entry left by %s (#846)', (_, first, second, forward) => {
      window.history.replaceState({ idx: 0 }, '', first);
      open();
      push(1, second);
      const [from, to] = forward ? [0, 1] : [1, 0];
      const url = [first, second];
      if (forward) step(0, first);
      vi.stubGlobal('scrollY', 500);
      step(to, url[to]!);
      vi.stubGlobal('scrollY', 0);
      step(from, url[from]!);
      vi.advanceTimersByTime(50);
      expect(window.scrollY).toBe(500);
    });

    it.each([
      ['a link of the router', () => push(1, '/courses')],
      [
        'a link to a fragment',
        () => {
          const link = document.body.appendChild(document.createElement('a'));
          link.href = '#cookies';
          link.addEventListener('click', (event) => event.preventDefault());
          link.click();
          link.remove();
        },
      ],
    ])('has the browser restore again before %s taken before the document has loaded (#842)', (_, follow) => {
      vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive');
      window.history.replaceState({ idx: 0 }, '', '/info');
      open();
      window.history.scrollRestoration = 'manual';
      follow();
      expect(window.history.scrollRestoration).toBe('auto');
    });

    it('keeps a loading page of an address with a fragment at its top (#842)', () => {
      window.history.replaceState({ idx: 0 }, '', '/info#cookies');
      open();
      push(1, '/courses');
      step(0, '/info#cookies');
      vi.advanceTimersByTime(50);
      document.documentElement.setAttribute('data-rendered-location', '/courses');
      const gone = startAtTop();
      // The browser brings the place of the entry back.
      scrolled(230);
      expect(window.scrollY).toBe(0);
      gone();
      // The page itself is left to the browser and to whatever finds the section.
      scrolled(400);
      grow(3200);
      expect(window.scrollY).toBe(400);
      document.documentElement.removeAttribute('data-rendered-location');
    });

    it('leaves to the browser an entry left by a link to a fragment, whatever was noted for it', () => {
      window.history.replaceState({ idx: 0 }, '', '/info');
      open();
      vi.stubGlobal('scrollY', 500);
      push(1, '/courses');
      step(0, '/info');
      vi.advanceTimersByTime(50);
      vi.stubGlobal('scrollY', 1043);
      fragment('/info#cookies');
      expect(places().map(([at]) => at)).not.toContainEqual(expect.stringMatching(/\/info$/));
      scrollTo.mockClear();
      step(0, '/info');
      vi.advanceTimersByTime(50);
      expect(scrollTo).not.toHaveBeenCalled();
      expect(window.history.scrollRestoration).toBe('auto');
    });

    // The router numbers it anew, and the address may be the same.
    it('does not give a new entry the place of an earlier one of its number and address', () => {
      window.history.replaceState({ idx: 0 }, '', '/chapters');
      open();
      push(1, '/info');
      vi.stubGlobal('scrollY', 500);
      step(0, '/chapters');
      push(1, '/info');
      // Left while the page before is still shown: it is opened at its top.
      rendered = '/chapters';
      step(0, '/chapters');
      rendered = undefined;
      scrollTo.mockClear();
      step(1, '/info');
      vi.advanceTimersByTime(50);
      grow(3000);
      expect(window.scrollY).toBe(0);
    });

    it('leaves a new entry where it is', () => {
      window.history.replaceState({ idx: 0 }, '', '/chapters');
      open();
      vi.stubGlobal('scrollY', 300);
      push(1, '/courses');
      step(0, '/chapters');
      push(1, '/quizzes');
      vi.advanceTimersByTime(50);
      grow(3000);
      expect(scrollTo).not.toHaveBeenCalled();
    });
  });

  // page-init.js notes it: the application's own listeners come with its script.
  it('leaves a reader who pressed before the script ran', () => {
    document.documentElement.setAttribute('data-pressed', '');
    start(1500);
    grow(3000);
    expect(scrollTo).not.toHaveBeenCalled();
    document.documentElement.removeAttribute('data-pressed');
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
    stop
      .splice(0)
      .reverse()
      .forEach((run) => run());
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

  it('goes back to it when the application sends the page just shown to its top later, then leaves the reader', () => {
    start(1500);
    grow(3000);
    expect(window.scrollY).toBe(1500);
    goToTop();
    expect(window.scrollY).toBe(0);
    scrolled(0);
    expect(window.scrollY).toBe(1500);
    scrolled(1500);
    scrolled(900);
    grow(3200);
    expect(window.scrollY).toBe(900);
  });

  it('leaves a reader who drags the scrollbar after it', () => {
    start(1500);
    grow(3000);
    scrolled(900);
    grow(3200);
    expect(window.scrollY).toBe(900);
  });

  // A browser restores a place late, on a page still short and without a word from the reader.
  it('goes on after a scroll on a page not yet long enough for the place', () => {
    start(1500);
    scrolled(230);
    grow(3000);
    expect(window.scrollY).toBe(1500);
  });

  // The content may get shorter than the place for good.
  it('forgets the place of an entry left at the top after it was there, also on a page now shorter', () => {
    start(1500);
    grow(3000);
    height = 700;
    vi.stubGlobal('scrollY', 0);
    window.dispatchEvent(new Event('pagehide'));
    expect(JSON.parse(sessionStorage.getItem('mish.place')!)).toEqual([]);
  });

  // A scroll from within the observer's callback raises "ResizeObserver loop …" in WebKit.
  it('does not scroll from within the callback of the size observer', () => {
    start(1500);
    height = 3000;
    resized.forEach((run) => run());
    expect(scrollTo).not.toHaveBeenCalled();
    vi.advanceTimersByTime(16);
    expect(window.scrollY).toBe(1500);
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
