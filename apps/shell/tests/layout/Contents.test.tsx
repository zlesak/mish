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
    const top = tops[this.id] ?? 0;
    return { top, bottom: top + 100 } as DOMRect;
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

describe('a page loaded at the address of a section (#666)', () => {
  let resized: () => void = () => undefined;
  let watched: Element[] = [];
  let into: ReturnType<typeof vi.fn<(this: Element) => void>>;
  const jumped = () => into.mock.contexts.map((element) => (element as Element).id);

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(run: () => void) {
          resized = run;
        }
        observe(element: Element) {
          watched.push(element);
        }
        disconnect() {
          resized = () => undefined;
        }
      },
    );
    into = vi.fn();
    watched = [];
    Element.prototype.scrollIntoView = into;
  });
  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });
  const grow = async () => {
    act(() => resized());
    await paint();
  };

  it('scrolls to the section, gives it the focus and follows it while the page grows above it', async () => {
    show('/info#two');
    await paint();
    expect(jumped()).toEqual(['two']);
    expect(document.activeElement?.id).toBe('two');
    await grow();
    expect(jumped()).toEqual(['two', 'two']);
  });

  // A page that is never shorter than the window keeps its height while a section in it changes.
  it('watches the sections too, not only the height of the page', async () => {
    show('/info#two');
    await paint();
    expect(watched).toContain(document.body);
    expect(watched.map((element) => element.id)).toEqual(expect.arrayContaining(['one', 'two', 'three']));
  });

  it('gives the focus once the section can take it: it may not be drawn yet', async () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementationOnce(() => undefined);
    show('/info#two');
    await paint();
    expect(document.activeElement).toBe(document.body);
    await grow();
    expect(document.activeElement?.id).toBe('two');
    focus.mockRestore();
  });

  it.each(['wheel', 'touchstart', 'pointerdown', 'keydown'])('leaves the page alone after a %s', async (type) => {
    show('/info#two');
    await paint();
    fireEvent(window, new Event(type));
    await grow();
    expect(jumped()).toEqual(['two']);
  });

  it('leaves the page alone after a scroll it did not make, such as a drag of the scrollbar', async () => {
    show('/info#two');
    await paint();
    // Its own scroll is heard too and changes nothing.
    fireEvent.scroll(window);
    await grow();
    expect(jumped()).toEqual(['two', 'two']);
    vi.stubGlobal('scrollY', 900);
    fireEvent.scroll(window);
    await grow();
    expect(jumped()).toEqual(['two', 'two']);
  });

  it('keeps following where the browser moved the scroll because the page changed its height', async () => {
    show('/info#two');
    await paint();
    vi.stubGlobal('scrollY', 300);
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 3300 });
    fireEvent.scroll(window);
    await grow();
    expect(jumped()).toEqual(['two', 'two']);
  });

  // A section whose data were not there when the page was first drawn.
  it('goes to a section that appears later', async () => {
    const page = (ids: readonly string[]) => (
      <MemoryRouter initialEntries={['/info#two']}>
        <WithContents label="Contents" items={items}>
          {ids.map((id) => (
            <section key={id} id={id} tabIndex={-1} />
          ))}
        </WithContents>
      </MemoryRouter>
    );
    const view = render(page(['one']));
    await paint();
    expect(jumped()).toEqual([]);
    view.rerender(page(['one', 'two']));
    await grow();
    expect(jumped()).toEqual(['two']);
    expect(document.activeElement?.id).toBe('two');
  });

  // A reload brings back a position before the parts have arrived, cut to the height there is by then.
  it('goes to the section even where the browser brought the page part of the way', async () => {
    vi.stubGlobal('scrollY', 177);
    show('/info#two');
    await paint();
    expect(jumped()).toEqual(['two']);
  });

  it('marks only what is in view', async () => {
    vi.stubGlobal('scrollY', 2000);
    tops = { one: -1900, two: -1100, three: 100 };
    Element.prototype.scrollIntoView = () => undefined;
    show('/info#one');
    await paint();
    expect(currents()[0]).toBe('#three location');
  });
});

describe('the end of a page with short sections (#666)', () => {
  it('gives each of the last sections its turn before the very end', async () => {
    show();
    await paint();
    // 200 px are left: the line has moved down to 400 px.
    await scrollTo(2200, { one: -2100, two: -100, three: 350 });
    expect(currents()[0]).toBe('#three location');
    await scrollTo(2100, { one: -2000, two: 0, three: 450 });
    expect(currents()[0]).toBe('#two location');
  });
});
