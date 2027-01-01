// @vitest-environment jsdom
// The edge between the panel and the scene (#995). jsdom lays nothing out: the layout's width and where the edge stands
// (the width of the panel) are given.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handlePlace, SIDE_PANEL_KEY, SidePanelEdge } from '../src/SidePanelEdge';

const labels = { width: 'Width', value: (percent: number) => `${percent} %`, fold: 'Fold', unfold: 'Unfold' };
const column = (px: number) => `clamp(min(20rem, 50%), ${px}px, calc(100% - min(22rem, 50%)))`;
let layoutWidth = 1000;
/** The panel's width while the layout has not been given one. */
const USUAL = 480;

const layout = () => screen.getByTestId('layout');
const sized = () => layout().style.getPropertyValue('--side-panel');
const separator = () => screen.getByRole('separator', { name: 'Width' });

beforeEach(() => {
  layoutWidth = 1000;
  localStorage.clear();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const asked = /, (\d+)px/.exec(
      (this.parentElement as HTMLElement | null)?.style.getPropertyValue('--side-panel') ?? '',
    )?.[1];
    const left = this.hasAttribute('data-side-panel-edge') ? Number(asked ?? USUAL) : 0;
    return { left, width: this.getAttribute('data-testid') === 'layout' ? layoutWidth : 0 } as DOMRect;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Layout({ fold = true }: { fold?: boolean }) {
  const [folded, setFolded] = useState(false);
  return (
    <div data-testid="layout">
      <SidePanelEdge labels={labels} folded={folded} onFold={fold ? setFolded : undefined} />
    </div>
  );
}

const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, pointerId = 1) =>
  fireEvent[type](separator(), { clientX: x, pointerId, button: 0, pointerType: 'touch' });

describe('the edge of the panel', () => {
  it('is a separator with the share of the layout as its value, and the usual width untouched', () => {
    render(<Layout />);
    expect(separator().getAttribute('aria-orientation')).toBe('vertical');
    expect(separator().getAttribute('aria-valuenow')).toBe('48');
    expect(separator().getAttribute('aria-valuemin')).toBe('32');
    expect(separator().getAttribute('aria-valuemax')).toBe('65');
    expect(separator().getAttribute('aria-valuetext')).toBe('48 %');
    expect(separator().tabIndex).toBe(0);
    expect(sized()).toBe('');
  });

  it.each([
    ['ArrowLeft', 464],
    ['ArrowRight', 496],
    ['Home', 320],
    ['End', 648],
  ])('%s gives a width and keeps it in the browser', (key, width) => {
    render(<Layout />);
    fireEvent.keyDown(separator(), { key });
    expect(sized()).toBe(column(width));
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBe(String(width));
  });

  it('follows a pointer from where it took the edge, within the limits, and keeps it on release', () => {
    render(<Layout />);
    pointer('pointerDown', 484);
    pointer('pointerMove', 604);
    expect(sized()).toBe(column(600));
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBeNull();
    pointer('pointerMove', 5000);
    pointer('pointerUp', 5000);
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBe('648');
    expect(separator().getAttribute('aria-valuenow')).toBe('65');
    pointer('pointerMove', 100);
    expect(sized()).toBe(column(648));
  });

  it('keeps to the first pointer while it drags: another one neither takes over nor ends it', () => {
    render(<Layout />);
    pointer('pointerDown', 484);
    pointer('pointerDown', 700, 2);
    pointer('pointerMove', 800, 2);
    pointer('pointerUp', 800, 2);
    pointer('pointerMove', 604);
    expect(sized()).toBe(column(600));
    pointer('pointerUp', 604);
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBe('600');
  });

  it.each([
    ['the usual width', null],
    ['the chosen width', 400],
  ])('returns %s on Escape during a drag and stores nothing', (_name, chosen) => {
    if (chosen) localStorage.setItem(SIDE_PANEL_KEY, String(chosen));
    render(<Layout />);
    const before = sized();
    pointer('pointerDown', (chosen ?? USUAL) + 4);
    pointer('pointerMove', 604);
    fireEvent.keyDown(separator(), { key: 'Escape' });
    expect(sized()).toBe(before);
    pointer('pointerMove', 640);
    pointer('pointerUp', 640);
    expect(sized()).toBe(before);
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBe(chosen ? String(chosen) : null);
  });

  it('ends a drag when the panel is folded under it, and can be dragged again', () => {
    render(<Layout />);
    pointer('pointerDown', 484);
    pointer('pointerMove', 604);
    fireEvent.click(screen.getByRole('button', { name: 'Fold' }));
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBe('600');
    fireEvent.click(screen.getByRole('button', { name: 'Unfold' }));
    pointer('pointerDown', 604, 2);
    pointer('pointerMove', 504, 2);
    expect(sized()).toBe(column(500));
  });

  it('chooses nothing by a press that does not move', () => {
    render(<Layout />);
    pointer('pointerDown', 484);
    pointer('pointerUp', 484);
    expect(sized()).toBe('');
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBeNull();
  });

  it('takes the kept width from the start, and a double click brings the usual one back', () => {
    localStorage.setItem(SIDE_PANEL_KEY, '600');
    render(<Layout />);
    expect(sized()).toBe(column(600));
    fireEvent.doubleClick(separator());
    expect(sized()).toBe('');
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBeNull();
    expect(separator().getAttribute('aria-valuenow')).toBe('48');
  });

  it('halves a layout too narrow for both, as large text makes it', () => {
    layoutWidth = 500;
    render(<Layout />);
    fireEvent.keyDown(separator(), { key: 'Home' });
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBe('250');
    fireEvent.keyDown(separator(), { key: 'End' });
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBe('250');
  });

  it('folds by the handle, which stays alone', () => {
    render(<Layout />);
    act(() => screen.getByRole('button', { name: 'Fold' }).click());
    expect(screen.queryByRole('separator')).toBeNull();
    const back = screen.getByRole('button', { name: 'Unfold' });
    expect(back.getAttribute('aria-expanded')).toBe('false');
    act(() => back.click());
    expect(separator()).toBeTruthy();
  });

  it('draws the bulge of the handle twice, the lower one for the second line of its focus (#1002)', () => {
    render(<Layout />);
    const lines = screen.getByRole('button').querySelector('svg')!.querySelectorAll('path');
    expect(lines).toHaveLength(2);
    expect(lines[0]!.getAttribute('d')).toBe(lines[1]!.getAttribute('d'));
  });

  it('has no handle where there is nothing to fold', () => {
    render(<Layout fold={false} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(separator()).toBeTruthy();
  });

  it('works without storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    render(<Layout />);
    fireEvent.keyDown(separator(), { key: 'End' });
    expect(sized()).toBe(column(648));
  });
});

describe('the place of the handle', () => {
  it('is mid height, also beside controls that leave the middle free', () => {
    expect(handlePlace(800, 55, [])).toBe(400);
    expect(handlePlace(800, 55, [[10, 200]])).toBe(400);
  });

  it('moves to the nearest place clear of a control: under an open list, over a bar at the foot', () => {
    expect(handlePlace(800, 55, [[10, 450]])).toBe(509);
    expect(handlePlace(800, 55, [[380, 800]])).toBe(321);
  });

  it('keeps to the foot where nothing is clear', () => {
    expect(handlePlace(400, 55, [[0, 400]])).toBe(345);
  });
});

describe('the handle drags the edge too', () => {
  const handle = () => screen.getByRole('button', { name: /Fold|Unfold/ });
  const on = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number) =>
    fireEvent[type](handle(), { clientX: x, pointerId: 1, button: 0, pointerType: 'touch' });

  it('gives the panel a width after a move of more than 5 px, and no click follows', () => {
    render(<Layout />);
    on('pointerDown', 500);
    on('pointerMove', 620);
    on('pointerUp', 620);
    fireEvent.click(handle(), { detail: 1 });
    expect(sized()).toBe(column(600));
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBe('600');
    expect(handle().getAttribute('aria-expanded')).toBe('true');
  });

  it('takes a shorter move for a click that folds, and a click by the keyboard after a drag too', () => {
    render(<Layout />);
    on('pointerDown', 500);
    on('pointerMove', 505);
    on('pointerUp', 505);
    expect(sized()).toBe('');
    fireEvent.click(handle(), { detail: 1 });
    expect(handle().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(handle());
    on('pointerDown', 500);
    on('pointerMove', 600);
    on('pointerUp', 600);
    fireEvent.click(handle());
    expect(handle().getAttribute('aria-expanded')).toBe('false');
  });

  it('opens a folded panel dragged out, from its least width', () => {
    render(<Layout />);
    fireEvent.click(handle());
    // Folded, the edge stands at the left of the layout.
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      return { left: 0, width: layoutWidth } as DOMRect;
    });
    on('pointerDown', 10);
    on('pointerMove', 30);
    expect(handle().getAttribute('aria-expanded')).toBe('true');
    expect(sized()).toBe(column(320));
    on('pointerMove', 410);
    on('pointerUp', 410);
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBe('400');
  });

  it('folds again on Escape during a drag that opened it', () => {
    render(<Layout />);
    fireEvent.click(handle());
    on('pointerDown', 484);
    on('pointerMove', 600);
    fireEvent.keyDown(handle(), { key: 'Escape' });
    expect(handle().getAttribute('aria-expanded')).toBe('false');
    expect(sized()).toBe('');
    expect(localStorage.getItem(SIDE_PANEL_KEY)).toBeNull();
  });
});

describe('a press by a pointer', () => {
  const handle = () => screen.getByRole('button', { name: /Fold|Unfold/ });

  it.each([
    ['the separator', () => separator()],
    ['the handle', () => handle()],
  ])('on %s takes the keyboard without a ring, which the first key brings', (_name, target) => {
    render(<Layout />);
    const press = { clientX: 484, pointerId: 1, button: 0 };
    const quiet = () => layout().firstElementChild!.hasAttribute('data-quiet');
    // Prevented: no text is selected under the pointer.
    expect(fireEvent.pointerDown(target(), press)).toBe(false);
    fireEvent.pointerUp(target(), press);
    expect(document.activeElement).toBe(target());
    expect(quiet()).toBe(true);
    fireEvent.keyDown(target(), { key: 'ArrowLeft' });
    expect(quiet()).toBe(false);
    fireEvent.pointerDown(target(), press);
    fireEvent.pointerUp(target(), press);
    act(() => target().blur());
    expect(quiet()).toBe(false);
  });

  it('gives up the drag on Escape wherever the keyboard is', () => {
    render(<Layout />);
    pointer('pointerDown', 484);
    pointer('pointerMove', 604);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(sized()).toBe('');
  });
});

describe('the handle where the scene is only partly in the window', () => {
  it('stands in the middle of the part in sight and follows the scrolling', async () => {
    let top = 400;
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      return { left: 0, top, height: 740, width: layoutWidth } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(110);
    vi.stubGlobal('innerHeight', 800);
    document.documentElement.style.setProperty('--mish-cookie-bar-height', '50px');
    render(<Layout />);
    const handle = screen.getByRole('button', { name: 'Fold' });
    expect(handle.style.insetBlockStart).toBe('175px');
    top = 0;
    fireEvent.scroll(window);
    await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
    expect(handle.style.insetBlockStart).toBe('');
    document.documentElement.style.removeProperty('--mish-cookie-bar-height');
    vi.unstubAllGlobals();
  });
});
