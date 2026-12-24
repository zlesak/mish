// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finishScroll, watchWheelSteps, WHEEL_IDLE, type Stop } from '../../src/landing/wheelSteps';

/** The opening with the top of the page, a step taller than the window, a step, and what follows. */
const stops: Stop[] = [
  { start: 0, end: 52 },
  { start: 800, end: 1100 },
  { start: 1900, end: 1900 },
  { start: 2700, end: Infinity },
];

describe('finishScroll', () => {
  it('goes on to the next stop in the direction of the scroll', () => {
    expect(finishScroll(100, 1, stops)).toBe(800);
    expect(finishScroll(1200, 1, stops)).toBe(1900);
    expect(finishScroll(2000, 1, stops)).toBe(2700);
    expect(finishScroll(1800, -1, stops)).toBe(1100);
    expect(finishScroll(700, -1, stops)).toBe(52);
  });

  it('leaves a resting place alone: a stop, inside a tall step, above the opening and below the steps', () => {
    for (const y of [0, 30, 52, 800, 950, 1100, 1900, 2700, 5000]) {
      expect(finishScroll(y, 1, stops), String(y)).toBeNull();
      expect(finishScroll(y, -1, stops), String(y)).toBeNull();
    }
  });

  it('never goes back: a few pixels past a stop stay there, a few short of it go on to it', () => {
    expect(finishScroll(1910, 1, stops)).toBeNull();
    expect(finishScroll(1890, -1, stops)).toBeNull();
    expect(finishScroll(1890, 1, stops)).toBe(1900);
    expect(finishScroll(1910, -1, stops)).toBe(1900);
  });
});

describe('watchWheelSteps', () => {
  let y = 0;
  let stepping = true;
  let stop: () => void;
  const scrollTo = vi.fn();
  const root = document.createElement('div');

  const scroll = (to: number) => {
    y = to;
    window.dispatchEvent(new Event('scroll'));
  };
  const wheel = (deltaY: number, to: number, init: WheelEventInit = {}) => {
    window.dispatchEvent(new WheelEvent('wheel', { deltaY, ...init }));
    scroll(to);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    y = 0;
    stepping = true;
    scrollTo.mockReset();
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y);
    vi.stubGlobal('scrollTo', scrollTo);
    vi.stubGlobal('matchMedia', () => ({ matches: stepping }));
    stop = watchWheelSteps(root, () => stops);
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('takes one notch on to the next step once the movement has rested', () => {
    wheel(100, 100);
    vi.advanceTimersByTime(WHEEL_IDLE - 1);
    expect(scrollTo).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 800, behavior: 'smooth' });
  });

  it('waits for the end of a fading tail and finishes once', () => {
    let at = 0;
    for (const delta of [60, 90, 70, 40, 20, 8, 3, 1]) {
      wheel(delta, (at += delta));
      vi.advanceTimersByTime(16);
    }
    vi.advanceTimersByTime(WHEEL_IDLE);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 800, behavior: 'smooth' });
  });

  it('does not loop: its own movement starts no other one', () => {
    wheel(100, 100);
    vi.advanceTimersByTime(WHEEL_IDLE);
    scroll(500);
    scroll(800);
    vi.advanceTimersByTime(WHEEL_IDLE * 3);
    expect(scrollTo).toHaveBeenCalledOnce();
  });

  it('lets a new notch take over during the movement, even where the browser gives it no distance', () => {
    wheel(100, 100);
    vi.advanceTimersByTime(WHEEL_IDLE);
    scroll(500);
    scrollTo.mockClear();
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 500, behavior: 'instant' });
    vi.advanceTimersByTime(WHEEL_IDLE);
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 52, behavior: 'smooth' });
  });

  it('does not stop a movement that has arrived', () => {
    wheel(100, 100);
    vi.advanceTimersByTime(WHEEL_IDLE);
    scroll(800);
    scrollTo.mockClear();
    wheel(-100, 700);
    vi.advanceTimersByTime(WHEEL_IDLE);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 52, behavior: 'smooth' });
  });

  it.each(['keydown', 'pointerdown', 'touchstart'])('drops a movement not yet finished on %s', (type) => {
    wheel(100, 100);
    window.dispatchEvent(new Event(type));
    vi.advanceTimersByTime(WHEEL_IDLE);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it.each(['keydown', 'pointerdown'])('lets its movement run on a %s that scrolls nothing', (type) => {
    wheel(100, 100);
    vi.advanceTimersByTime(WHEEL_IDLE);
    scroll(500);
    scrollTo.mockClear();
    window.dispatchEvent(new Event(type));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it.each([
    ['a scroll key', new KeyboardEvent('keydown', { key: 'Home' })],
    ['a touch', new Event('touchstart')],
  ])('stops its movement on %s, so WebKit goes where the reader says', (_name, event) => {
    wheel(100, 100);
    vi.advanceTimersByTime(WHEEL_IDLE);
    scroll(500);
    scrollTo.mockClear();
    window.dispatchEvent(event);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 500, behavior: 'instant' });
  });

  it('never moves the page for another input: keys, the scrollbar, a fragment', () => {
    window.dispatchEvent(new Event('keydown'));
    scroll(400);
    vi.advanceTimersByTime(WHEEL_IDLE * 3);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('does nothing when the page did not move, for a zoom, or for a sideways wheel', () => {
    window.dispatchEvent(new WheelEvent('wheel', { deltaY: 100 }));
    vi.advanceTimersByTime(WHEEL_IDLE);
    wheel(100, 100, { ctrlKey: true });
    wheel(0, 100, { deltaX: 100 });
    vi.advanceTimersByTime(WHEEL_IDLE);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('does nothing in a low window and with reduced motion', () => {
    stepping = false;
    wheel(100, 100);
    vi.advanceTimersByTime(WHEEL_IDLE);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('listens passively and takes its listeners with it', () => {
    stop();
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    stop = watchWheelSteps(root, () => stops);
    expect(add).toHaveBeenCalledWith('wheel', expect.any(Function), { passive: true });
    wheel(100, 100);
    stop();
    expect(remove.mock.calls.map(([type]) => type).sort()).toEqual(add.mock.calls.map(([type]) => type).sort());
    vi.advanceTimersByTime(WHEEL_IDLE);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
