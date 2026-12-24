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
});
