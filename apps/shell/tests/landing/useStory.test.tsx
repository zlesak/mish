// @vitest-environment jsdom
// #611: an arrival at an address with an anchor opens its step at once; only then do links travel smoothly. Back and
// reload leave the reader where the browser puts them.
import { useRef } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavigationType } from 'react-router';
import type * as UseStory from '../../src/landing/useStory';

let useStepScroll: typeof UseStory.useStepScroll;
const into = vi.fn();

function Story({ arrival = 'POP' as `${NavigationType}` }) {
  const ref = useRef<HTMLDivElement>(null);
  useStepScroll(ref, arrival);
  return (
    <div ref={ref}>
      <div id="intro" data-scene="intro" />
      <div id="quiz" data-scene="quiz" />
    </div>
  );
}

const travels = () => document.documentElement.hasAttribute('data-travel');
const documentOpenedBy = (type: string) =>
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type } as never]);

beforeEach(async () => {
  // A new document: nothing of the landing page has been shown yet.
  vi.resetModules();
  ({ useStepScroll } = await import('../../src/landing/useStory'));
  Element.prototype.scrollIntoView = into;
  into.mockReset();
  documentOpenedBy('navigate');
  window.location.hash = '#quiz';
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('useStepScroll', () => {
  it('jumps to the step of the address on the first load, and turns smooth travel on afterwards', () => {
    vi.useFakeTimers();
    const { unmount } = render(<Story />);
    expect(into).toHaveBeenCalledExactlyOnceWith({ behavior: 'instant' });
    expect(into.mock.contexts[0]).toBe(document.getElementById('quiz'));
    expect(travels()).toBe(false);
    vi.advanceTimersByTime(100);
    expect(travels()).toBe(true);
    unmount();
    expect(travels()).toBe(false);
  });

  it('on Back to the page puts the reader where they were, not on the step of the address', () => {
    vi.useFakeTimers();
    const to = vi.fn();
    vi.stubGlobal('scrollTo', to);
    const at = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(0);
    const first = render(<Story />);
    at.mockReturnValue(3882);
    fireEvent.scroll(window);
    first.unmount();
    at.mockReturnValue(0);
    into.mockReset();
    render(<Story />);
    // Chromium goes to the anchor by itself once the page is there; the position is put back after that.
    at.mockReturnValue(739);
    fireEvent.scroll(window);
    vi.advanceTimersByTime(100);
    expect(into).not.toHaveBeenCalled();
    expect(to).toHaveBeenCalledExactlyOnceWith({ top: 3882, behavior: 'instant' });
    vi.unstubAllGlobals();
  });

  it('jumps when a link leads to the step, also after the page has been shown', () => {
    render(<Story />).unmount();
    into.mockReset();
    render(<Story arrival="PUSH" />);
    expect(into).toHaveBeenCalledOnce();
  });

  it.each(['reload', 'back_forward'])(
    'leaves the position the browser restored when the document is opened by %s',
    (type) => {
      vi.useFakeTimers();
      documentOpenedBy(type);
      vi.spyOn(window, 'scrollY', 'get').mockReturnValue(3882);
      render(<Story />);
      vi.advanceTimersByTime(100);
      expect(into).not.toHaveBeenCalled();
    },
  );

  it('goes to the step of the address when nothing is remembered and the browser restored nothing', () => {
    vi.useFakeTimers();
    documentOpenedBy('back_forward');
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(0);
    render(<Story />);
    expect(into).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(into).toHaveBeenCalledExactlyOnceWith({ behavior: 'instant' });
  });

  it('keeps a position of its own for the entry a link with an anchor makes, which has no key', () => {
    vi.useFakeTimers();
    const to = vi.fn();
    vi.stubGlobal('scrollTo', to);
    const at = vi.spyOn(window, 'scrollY', 'get').mockReturnValue(0);
    const scrolledTo = (y: number) => {
      at.mockReturnValue(y);
      fireEvent.scroll(window);
    };
    // The first entry of the visit, as the router leaves it: a number and no key.
    window.history.replaceState({ idx: 0 }, '', '/');
    const first = render(<Story />);
    scrolledTo(3882);
    const firstEntry = window.history.state as object;
    expect(firstEntry).toMatchObject({ idx: 0 });
    first.unmount();
    // Back on the page by a link, then an anchor of the page itself: an entry without a key.
    window.history.pushState({ idx: 2, key: 'logo' }, '', '/');
    const again = render(<Story arrival="PUSH" />);
    window.history.pushState(null, '', '/#quiz');
    scrolledTo(2300);
    again.unmount();
    // Back through the history to the first entry.
    window.history.replaceState(firstEntry, '', '/');
    at.mockReturnValue(0);
    render(<Story />);
    vi.advanceTimersByTime(100);
    expect(to).toHaveBeenCalledExactlyOnceWith({ top: 3882, behavior: 'instant' });
    vi.unstubAllGlobals();
  });

  // #878: the heights of the steps change with the device's turn, so the same position is another step.
  describe('turning the device', () => {
    // Where the two steps start in the page, upright and on its side; the page scrolls by `y`.
    let y = 0;
    let [width, height] = [390, 844];
    const tops = () => (width < height ? { intro: 0, quiz: 1900 } : { intro: 0, quiz: 900 });
    const story = () => {
      vi.useFakeTimers();
      vi.spyOn(window, 'innerWidth', 'get').mockImplementation(() => width);
      vi.spyOn(window, 'innerHeight', 'get').mockImplementation(() => height);
      vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y);
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const top = (tops()[(this.id || 'intro') as 'intro' | 'quiz'] ?? 0) - y;
        // The story ends a window below its last step.
        return { top, bottom: this.id ? top : tops().quiz + 900 - y } as DOMRect;
      });
      into.mockImplementation(function (this: Element) {
        y = tops()[this.id as 'intro' | 'quiz'];
      });
      window.location.hash = '';
      [y, width, height] = [0, 390, 844];
      render(<Story arrival="PUSH" />);
    };
    const scrollTo = (to: number) => {
      y = to;
      fireEvent.scroll(window);
    };
    const resize = (to: [number, number], moved = y) => {
      [width, height] = to;
      fireEvent.resize(window);
      // What the browser does to the position on the way.
      scrollTo(moved);
      vi.advanceTimersByTime(1000);
    };

    it('keeps the reader on their step, both ways and several times', () => {
      story();
      scrollTo(1900);
      for (const to of [
        [844, 390],
        [390, 844],
        [844, 390],
      ] as const) {
        into.mockClear();
        resize([...to], 0);
        expect(into.mock.contexts).toEqual([document.getElementById('quiz')]);
        expect(y).toBe(tops().quiz);
        fireEvent.scroll(window);
      }
    });

    it('leaves a reader who has scrolled on, below the story, or whose window only changed its height', () => {
      story();
      scrollTo(1900);
      scrollTo(0);
      resize([844, 390]);
      scrollTo(3000);
      resize([390, 844]);
      scrollTo(1900);
      resize([390, 300], 0);
      expect(into).not.toHaveBeenCalled();
    });

    it('takes a turn reported as two resizes, the width first, as one', () => {
      story();
      scrollTo(1900);
      resize([844, 390], 900);
      for (const size of [
        [390, 390],
        [390, 844],
      ] as const) {
        [width, height] = size;
        fireEvent.resize(window);
        // The browser's own scroll between the two, and frames enough for the page to act on the first.
        scrollTo(0);
        vi.advanceTimersByTime(100);
      }
      expect(y).toBe(tops().quiz);
    });

    it('keeps the place where the page could not be moved there, until the reader scrolls', () => {
      story();
      scrollTo(1900);
      // On its side the page ends before the step: it stays short of it.
      into.mockImplementation(() => (y = width < height ? tops().quiz : 500));
      resize([844, 390], 0);
      expect(y).toBe(500);
      resize([390, 844]);
      expect(y).toBe(tops().quiz);
    });

    it.each(['touchStart', 'pointerDown', 'wheel', 'keyDown'] as const)(
      'does not put back a reader who moves the page right after the turn (%s)',
      (input) => {
        story();
        scrollTo(1900);
        [width, height] = [844, 390];
        fireEvent.resize(window);
        fireEvent[input](window);
        scrollTo(0);
        vi.advanceTimersByTime(1000);
        expect(into).not.toHaveBeenCalled();
      },
    );

    // The size and what the browser does to the position, without waiting for the turn to be over.
    const report = (size: [number, number], moved = y) => {
      [width, height] = size;
      fireEvent.resize(window);
      scrollTo(moved);
      vi.advanceTimersByTime(100);
    };

    it.each([
      [
        [390, 664],
        [390, 340],
        [844, 340],
      ],
      [
        [844, 340],
        [844, 664],
        [390, 664],
      ],
    ] as [number, number][][])('takes a turn reported the height first as one: %j, %j, %j', (from, between, to) => {
      story();
      resize(from);
      scrollTo(tops().quiz);
      report(between, 0);
      resize(to);
      expect(y).toBe(tops().quiz);
    });

    it("takes a lasting change of the height for one, and the scrolls around it for the reader's", () => {
      story();
      report([390, 700]);
      scrollTo(1900);
      vi.advanceTimersByTime(1000);
      resize([844, 390], 0);
      expect(y).toBe(tops().quiz);
      scrollTo(0);
      into.mockClear();
      resize([844, 700]);
      expect(into).not.toHaveBeenCalled();
      scrollTo(900);
      resize([390, 700], 0);
      expect(y).toBe(tops().quiz);
    });

    it('puts the reader back also when the browser moves the page only after the first frames', () => {
      story();
      scrollTo(1900);
      report([844, 390]);
      scrollTo(0);
      vi.advanceTimersByTime(1000);
      expect(y).toBe(tops().quiz);
    });

    it('keeps the turn when the window is turned back before it is over', () => {
      story();
      scrollTo(1900);
      report([844, 390]);
      resize([390, 844], 0);
      expect(y).toBe(tops().quiz);
    });

    // A slow page: the window has turned again when the wait for the last turn ends, its resize not yet reported.
    it.each([0, 100])('keeps the turn that the window reports late (%i ms after it)', (late) => {
      story();
      scrollTo(1900);
      report([844, 390], 900);
      [width, height] = [390, 844];
      vi.advanceTimersByTime(400 + late);
      fireEvent.resize(window);
      // What the browser does to the position, before and after the page has had its frames.
      scrollTo(900);
      vi.advanceTimersByTime(100);
      scrollTo(0);
      vi.advanceTimersByTime(1000);
      expect(y).toBe(tops().quiz);
    });

    it('does not take a place from a window that has turned and not said so', () => {
      story();
      scrollTo(1900);
      resize([844, 390]);
      report([844, 340]);
      scrollTo(900);
      [width, height] = [390, 844];
      // The wait for the change of the height ends here, where the same position is the opening.
      vi.advanceTimersByTime(1000);
      fireEvent.resize(window);
      vi.advanceTimersByTime(1000);
      expect(y).toBe(tops().quiz);
    });

    it('keeps the place also when only the end of the turn moves the page, short of it', () => {
      story();
      scrollTo(1900);
      // The browser reports the scroll the page made after the fact, and on its side the page ends before the step.
      into.mockImplementation(() => {
        y = width < height ? tops().quiz : 500;
        window.setTimeout(() => fireEvent.scroll(window), 0);
      });
      report([844, 390]);
      scrollTo(0);
      vi.advanceTimersByTime(1000);
      expect(y).toBe(500);
      resize([390, 844]);
      expect(y).toBe(tops().quiz);
    });
  });
});
