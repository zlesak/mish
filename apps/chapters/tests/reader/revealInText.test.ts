// @vitest-environment jsdom
// A hit of the search comes to the free part of the window: below the header and the scene stuck there, above the bar.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { revealInText } from '../../src/reader/revealInText';
import styles from '../../src/reader/Reader.module.css';

const scrollBy = vi.fn();
const before = { innerHeight: window.innerHeight, scrollBy: window.scrollBy };
const height = (element: Element, value: number) =>
  Object.defineProperty(element, 'offsetHeight', { configurable: true, value });

/** The reader of a window 640 high: header 60, scene 316, bar 100; the hit's middle at `middle`. */
function hitAt(middle: number) {
  document.body.innerHTML = `<header></header>
    <div class="${styles.columns}"><section class="${styles.model}"></section>
    <div><p>chocholík</p><nav class="${styles.nextPrev}"></nav></div></div>`;
  height(document.querySelector('header')!, 60);
  const model = document.querySelector<HTMLElement>(`.${styles.model}`)!;
  height(model, 316);
  model.style.position = 'sticky';
  height(document.querySelector('nav')!, 100);
  const range = document.createRange();
  range.selectNodeContents(document.querySelector('p')!.firstChild!); // a hit lies in a text node
  range.getBoundingClientRect = () => ({ top: middle - 12, height: 24 }) as DOMRect;
  return range;
}
/** Where the hit's middle ends up. */
const lands = (middle: number) => middle - (scrollBy.mock.calls.at(-1)![0] as ScrollToOptions).top!;

beforeEach(() => {
  vi.stubGlobal('innerHeight', 640);
  vi.stubGlobal('scrollBy', scrollBy);
});
afterEach(() => {
  vi.stubGlobal('innerHeight', before.innerHeight);
  vi.stubGlobal('scrollBy', before.scrollBy);
  delete (window as { matchMedia?: unknown }).matchMedia;
  document.documentElement.style.removeProperty('--mish-cookie-bar-height');
  document.body.innerHTML = '';
  scrollBy.mockClear();
});

describe('a hit of the search (#613)', () => {
  it('lands below the stuck scene and above the bar', () => {
    // Free: 60 + 316 = 376 to 640 - 100 - 16 = 524.
    revealInText(hitAt(100));
    expect(lands(100)).toBe(450);
  });

  it('keeps clear of the cookie bar too', () => {
    document.documentElement.style.setProperty('--mish-cookie-bar-height', '80px');
    revealInText(hitAt(600));
    expect(lands(600)).toBe(410);
  });

  it('beside the scene (two columns) only the header and the bar are in the way', () => {
    window.matchMedia = () => ({ matches: true }) as MediaQueryList;
    revealInText(hitAt(100));
    expect(lands(100)).toBe(292);
  });

  it('first scrolls the boxes of their own the hit is in (a wide table, sideways), then the window', () => {
    const range = hitAt(100);
    const scrollIntoView = vi.fn();
    document.querySelector('p')!.scrollIntoView = scrollIntoView;
    revealInText(range);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });
    expect(scrollIntoView.mock.invocationCallOrder[0]).toBeLessThan(scrollBy.mock.invocationCallOrder[0]!);
  });

  it('a scene that does not stick is not in the way, only the header is', () => {
    const range = hitAt(100);
    document.querySelector<HTMLElement>(`.${styles.model}`)!.style.position = 'relative';
    revealInText(range);
    // Free: 60 to 524.
    expect(lands(100)).toBe(292);
  });

  it('with no free room left it is just under the scene', () => {
    const range = hitAt(100);
    height(document.querySelector('nav')!, 300);
    revealInText(range);
    expect(lands(100)).toBe(396);
  });
});
