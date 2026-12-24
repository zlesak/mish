// @vitest-environment jsdom
// #611: after a notice above the story, snapping waits for the reader's next drag; it never comes back by itself.
import { afterEach, describe, expect, it } from 'vitest';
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
afterEach(() => stop?.());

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
});
