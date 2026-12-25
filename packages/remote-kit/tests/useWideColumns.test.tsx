// The keyboard across a change of the layout (#613), the reader's and the model detail's.
import { act, cleanup, render, screen } from '@testing-library/react';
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
