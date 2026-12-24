// @vitest-environment jsdom
// #666: the contents at the side of the profile and of the information page: links to the sections, the section in view
// marked with aria-current, a disclosure on a narrow window.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithContents } from '../../src/layout/Contents';

const items = [
  { id: 'one', title: 'First' },
  { id: 'two', title: 'Second' },
  { id: 'three', title: 'Third' },
];
let tops: Record<string, number> = {};
let frames: FrameRequestCallback[] = [];
const paint = () =>
  act(() => {
    while (frames.length) frames.shift()!(0);
  });
const scrollTo = async (y: number, next: Record<string, number>) => {
  tops = next;
  vi.stubGlobal('scrollY', y);
  fireEvent.scroll(window);
  await paint();
};

beforeEach(() => {
  tops = { one: 100, two: 900, three: 1700 };
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  vi.stubGlobal('innerHeight', 600);
  vi.stubGlobal('scrollY', 0);
  Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 3000 });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return { top: tops[this.id] ?? 0 } as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (path = '/info') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <WithContents label="Contents" items={items}>
        {items.map((item) => (
          <section key={item.id} id={item.id} tabIndex={-1}>
            {item.title}
          </section>
        ))}
      </WithContents>
    </MemoryRouter>,
  );
/** The side list; the disclosure of a narrow window holds the same links. */
const side = (name: string) => screen.getAllByRole('link', { name, hidden: true })[0]!;
const currents = () =>
  [...document.querySelectorAll('[aria-current]')].map(
    (a) => `${a.getAttribute('href')} ${a.getAttribute('aria-current')}`,
  );

describe('contents at the side', () => {
  it('is a named navigation with a link to every section', () => {
    show();
    expect(screen.getByRole('navigation', { name: 'Contents' })).toBeTruthy();
    for (const item of items) expect(side(item.title).getAttribute('href')).toBe(`#${item.id}`);
  });

  it('marks one section in view, follows the scroll and takes the last one at the end of the page', async () => {
    show();
    await paint();
    expect(currents()).toEqual(['#one location', '#one location']);
    await scrollTo(800, { one: -700, two: 100, three: 900 });
    expect(currents()).toEqual(['#two location', '#two location']);
    await scrollTo(2400, { one: -2300, two: -1500, three: 400 });
    expect(currents()).toEqual(['#three location', '#three location']);
    // Nothing is announced while the page scrolls.
    expect(document.querySelector('[aria-live], [role="status"]')).toBeNull();
  });

  it('keeps the chosen section marked while the page stays where the jump ended', async () => {
    show();
    await paint();
    // The second section cannot reach the top: the page is at its end.
    vi.stubGlobal('scrollY', 2400);
    tops = { one: -2300, two: 200, three: 400 };
    fireEvent.click(side('Second'));
    await paint();
    fireEvent.resize(window);
    await paint();
    expect(currents()[0]).toBe('#two location');
    await scrollTo(2000, { one: -1900, two: 600, three: 800 });
    expect(currents()[0]).toBe('#one location');
  });

  it('marks the section of the address on arrival', async () => {
    vi.stubGlobal('scrollY', 2400);
    tops = { one: -2300, two: 100, three: 400 };
    show('/info#two');
    await paint();
    expect(currents()[0]).toBe('#two location');
  });

  it('the disclosure of a narrow window closes once a section is chosen', () => {
    show();
    const details = document.querySelector('details')!;
    expect(details.querySelector('summary')!.textContent).toBe('Contents');
    details.open = true;
    fireEvent.click(screen.getAllByRole('link', { name: 'Second', hidden: true })[1]!);
    expect(details.open).toBe(false);
  });
});
