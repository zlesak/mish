// The keyboard across a change of the layout (#613), the reader's and the model detail's.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWideColumns } from '../src/sceneLayout';

let wide = true;
const listeners = new Set<() => void>();
const narrow = () =>
  act(() => {
    wide = false;
    listeners.forEach((listener) => listener());
  });

beforeEach(() => {
  wide = true;
  window.matchMedia = (() => ({
    get matches() {
      return wide;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  listeners.clear();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

/** A button the narrow layout does not have; `elsewhere` takes the focus before the page's turn. */
function Columns({ instead, elsewhere }: { instead: (lost: HTMLElement) => HTMLElement | null; elsewhere?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const isWide = useWideColumns(ref, instead);
  return (
    <div ref={ref}>
      {isWide ? <button>wide only</button> : null}
      <button ref={(button) => void (elsewhere && !isWide && button?.focus())}>other</button>
    </div>
  );
}
const button = (name: string) => screen.getByRole('button', { name });

/** The columns in the order of the layout, with a scene that can be in full screen. */
function Scene({ full, gone }: { full?: boolean; gone?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const isWide = useWideColumns(ref);
  return (
    <div ref={ref}>
      <output>{isWide ? 'wide' : 'narrow'}</output>
      {gone ? null : <div data-testid="scene" data-fullscreen={full ? 'fallback' : undefined} />}
    </div>
  );
}
/** The layout changes two frames after the end of a full screen. */
const frames = () =>
  act(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const layout = () => screen.getByRole('status').textContent;

describe('a change of the layout under a full screen', () => {
  it('waits until the replacement of full screen is over', async () => {
    const page = render(<Scene full />);
    narrow();
    expect(layout()).toBe('wide');
    await act(async () => page.rerender(<Scene />));
    await frames();
    expect(layout()).toBe('narrow');
  });

  it('takes place when the scene that was in full screen is gone', async () => {
    const page = render(<Scene full />);
    narrow();
    await act(async () => page.rerender(<Scene gone />));
    await frames();
    expect(layout()).toBe('narrow');
  });

  it.each(['fullscreen', 'webkitFullscreen'])('waits for the browser’s own %s, which only it says', async (name) => {
    render(<Scene />);
    Object.defineProperty(document, `${name}Element`, { value: screen.getByTestId('scene'), configurable: true });
    narrow();
    expect(layout()).toBe('wide');
    Reflect.deleteProperty(document, `${name}Element`);
    fireEvent(document, new Event(`${name.toLowerCase()}change`));
    await frames();
    expect(layout()).toBe('narrow');
  });
});

describe('a change of the layout', () => {
  it('asks where to go for what it removed, and goes there', () => {
    const instead = vi.fn((_: HTMLElement) => button('other'));
    render(<Columns instead={instead} />);
    const lost = button('wide only');
    lost.focus();
    narrow();
    expect(instead).toHaveBeenCalledWith(lost);
    expect(document.activeElement).toBe(button('other'));
  });

  it('leaves the focus where somebody has already put it', () => {
    const instead = vi.fn(() => null);
    render(<Columns instead={instead} elsewhere />);
    button('wide only').focus();
    narrow();
    expect(document.activeElement).toBe(button('other'));
    expect(instead).not.toHaveBeenCalled();
  });
});
