// @vitest-environment jsdom
// Dragging an item by its grip (#994). jsdom lays nothing out: the items' boxes are given, and they move with the page.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startDrag } from '../src/dragOrder';

const HEIGHT = 568;
let scrolled = 0;
let items: HTMLElement[] = [];
const drop = vi.fn();

const send = (type: string, props: object = {}) =>
  window.dispatchEvent(
    Object.assign(new Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, buttons: 1, ...props }),
  );
const move = (clientY: number, props: object = {}) => send('pointermove', { clientY, ...props });
const press = (clientY: number, from = 0, pointerId = 1) =>
  startDrag({ button: 0, pointerId, clientY, preventDefault: () => {} }, () => items, from, drop);
const frames = () => vi.advanceTimersByTime(200);
const marked = () => items.filter((item) => 'drop' in item.dataset || 'dragging' in item.dataset);

/** An item of 100 px, `top` px under the top of the unscrolled page. */
function item(top: number) {
  const element = document.createElement('div');
  element.getBoundingClientRect = () => new DOMRect(0, top - scrolled, 200, 80);
  return element;
}

beforeEach(() => {
  vi.useFakeTimers();
  scrolled = 0;
  drop.mockClear();
  items = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => item(20 + i * 100));
  vi.stubGlobal('innerHeight', HEIGHT);
  vi.stubGlobal('scrollBy', (_x: number, y: number) => (scrolled += y));
});
afterEach(() => {
  send('keydown', { key: 'Escape' });
  send('pointercancel');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a press that is no drag', () => {
  it.each([
    ['top', 40],
    ['bottom', HEIGHT - 60],
  ])('jitter near the %s edge neither marks, scrolls nor drops', (_, at) => {
    scrolled = 100;
    press(at, 2);
    for (const y of [at + 1, at - 1, at + 2, at, at - 7]) move(y);
    frames();
    expect(marked()).toEqual([]);
    send('pointerup');
    expect(scrolled).toBe(100);
    expect(drop).not.toHaveBeenCalled();
  });
});

describe('an edge of the window', () => {
  it('scrolls for a pointer dragged to it, and the item goes there', () => {
    press(60);
    move(HEIGHT - 20);
    frames();
    expect(scrolled).toBeGreaterThan(0);
    send('pointerup');
    expect(drop).toHaveBeenCalledWith(expect.any(Number));
  });

  it.each([
    ['bottom', HEIGHT - 60, -30],
    ['top', 40, 30],
  ])('does not scroll for a pointer moving away from the %s one it was pressed at', (_, at, by) => {
    scrolled = 200;
    press(at, 3);
    move(at + by);
    frames();
    expect(scrolled).toBe(200);
  });

  it.each([
    ['bottom', HEIGHT - 60, 10, 1],
    ['top', 60, -10, -1],
  ])('scrolls once the pointer moves towards the %s one it was pressed at', (_, at, by, sign) => {
    scrolled = 200;
    press(at, 3);
    move(at + by);
    frames();
    expect(Math.sign(scrolled - 200)).toBe(sign);
  });
});

describe('a drag that ends without a release', () => {
  const ended = () => {
    expect(marked()).toEqual([]);
    move(500);
    send('pointerup');
    expect(marked()).toEqual([]);
    expect(drop).not.toHaveBeenCalled();
  };

  it('ends at a move with no button held', () => {
    press(60);
    move(300);
    move(310, { buttons: 0 });
    ended();
  });

  it.each(['pointercancel', 'lostpointercapture', 'pointerdown'])('ends on %s of its pointer', (type) => {
    press(60);
    move(300);
    send(type);
    ended();
  });
});

describe('one drag at a time', () => {
  it('a second finger starts none, and its release ends none', () => {
    press(60);
    press(160, 1, 2);
    move(300);
    move(0, { pointerId: 2 });
    send('pointerup', { pointerId: 2 });
    expect(drop).not.toHaveBeenCalled();
    send('pointerup');
    expect(drop.mock.calls).toEqual([[2]]);
  });

  it('counts the places among the items there are at the release', () => {
    press(260, 2);
    move(400);
    items = items.slice(1);
    send('pointerup');
    // Now the second of seven: it goes behind the one that was the fourth.
    expect(drop.mock.calls).toEqual([[2]]);
  });
});
