// @vitest-environment jsdom
// The edge between the panel and the scene (#995). jsdom lays nothing out: the layout's width and where the edge stands
// (the width of the panel) are given.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SIDE_PANEL_KEY, SidePanelEdge } from '../src/SidePanelEdge';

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

const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number) =>
  fireEvent[type](separator(), { clientX: x, pointerId: 1, button: 0, pointerType: 'touch' });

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
