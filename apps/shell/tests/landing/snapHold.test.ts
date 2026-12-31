// @vitest-environment jsdom
// #611: after a notice above the story, snapping waits for the reader's next drag; it never comes back by itself.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchSnapHold } from '../../src/landing/snapHold';

const held = () => document.documentElement.hasAttribute('data-snap-held');
const touch = (type: string, fingers: number) => {
  const event = new Event(type);
  Object.defineProperty(event, 'touches', { value: Array.from({ length: fingers }) });
  window.dispatchEvent(event);
};
const scroll = () => window.dispatchEvent(new Event('scroll'));
const watch = (notice: boolean) => {
  document.body.innerHTML = `<main>${notice ? '<div data-scene-notice></div>' : ''}<div id="story"></div></main>`;
  return watchSnapHold(document.getElementById('story')!);
};
const leave = () => document.querySelector('[data-scene-notice]')!.remove();

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  vi.unstubAllGlobals();
});

/** jsdom has no layout: the step is as tall as `height` says, in a window of 768 px. */
const watchStep = (height: { value: number }) => {
  let resized = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  document.body.innerHTML = '<main><div id="story"><section data-scene="chapter"></section></div></main>';
  Object.defineProperty(document.querySelector('section')!, 'offsetHeight', { get: () => height.value });
  stop = watchSnapHold(document.getElementById('story')!);
  return { resize: () => resized() };
};
const drag = () => {
  touch('touchstart', 1);
  scroll();
  touch('touchend', 0);
};

describe('the hold of the snapping', () => {
  it('holds nothing on a page without a notice', () => {
    stop = watch(false);
    expect(held()).toBe(false);
  });

  it('holds after the notice has left until a finger scrolls the page', () => {
    stop = watch(true);
    expect(held()).toBe(true);
    // A drag under the notice releases nothing.
    touch('touchstart', 1);
    scroll();
    touch('touchend', 0);
    leave();
    // A scroll of no finger, and a tap, move nothing under one.
    scroll();
    touch('touchstart', 1);
    touch('touchend', 0);
    scroll();
    expect(held()).toBe(true);
    touch('touchstart', 1);
    scroll();
    expect(held()).toBe(false);
  });

  it('holds for a notice that comes later, and lets go when the page is left', async () => {
    stop = watch(false);
    const notice = document.createElement('div');
    notice.setAttribute('data-scene-notice', '');
    document.querySelector('main')!.prepend(notice);
    await Promise.resolve();
    expect(held()).toBe(true);
    stop();
    expect(held()).toBe(false);
  });

  it('holds while a step is taller than the window, whatever the reader drags', () => {
    const height = { value: window.innerHeight + 100 };
    const page = watchStep(height);
    expect(held()).toBe(true);
    drag();
    expect(held()).toBe(true);
    // It fits again: nothing moves the page until the reader's next drag.
    height.value = window.innerHeight;
    page.resize();
    expect(held()).toBe(true);
    drag();
    expect(held()).toBe(false);
  });

  it('holds once a step grows taller than the window, or the window too low for it', () => {
    const height = { value: window.innerHeight };
    const page = watchStep(height);
    expect(held()).toBe(false);
    height.value += 100;
    page.resize();
    expect(held()).toBe(true);
    height.value -= 100;
    drag();
    expect(held()).toBe(false);
    height.value += 100;
    window.dispatchEvent(new Event('resize'));
    expect(held()).toBe(true);
  });
});
