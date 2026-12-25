// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { useEffect, useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCollapseMove, type CollapseMove } from '../../src/reader/useCollapseMove';

const api = {} as { set: (collapsed: boolean) => void; press: () => void };

/** The parts the hook works with, without the reader around them. */
function Columns() {
  const [collapsed, setCollapsed] = useState(false);
  const moveRef = useRef<CollapseMove | null>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLSpanElement>(null);
  const press = useCollapseMove({
    textRef,
    barRef,
    handleRef,
    size: { collapsed, moveRef } as never,
  });
  useEffect(() => {
    Object.assign(api, { press, set: (next: boolean) => moveRef.current?.(next, () => setCollapsed(next)) });
  });
  return (
    <>
      <span ref={handleRef}>{collapsed ? <button aria-expanded="false">handle</button> : null}</span>
      <section>
        <div ref={barRef}>
          <button aria-expanded="true">collapse</button>
        </div>
      </section>
      <div ref={textRef}>
        <div role="region" tabIndex={-1} aria-label="article">
          <p>text</p>
        </div>
      </div>
    </>
  );
}

describe('useCollapseMove (#858)', () => {
  afterEach(() => vi.restoreAllMocks());

  /** The paragraph's top as the layout would put it, before and after the change. */
  const layout = (tops: () => number) => {
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const top = this.tagName === 'P' ? tops() : 0;
      return { top, bottom: top + 2000, height: 2000 } as DOMRect;
    });
  };

  it('scrolls by as much as the line being read moved', () => {
    let top = 100;
    layout(() => top);
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    const view = render(<Columns />);
    act(() => {
      api.set(true);
      top = -200;
    });
    expect(scrollBy).toHaveBeenCalledWith({ top: -300, behavior: 'instant' });
    view.unmount();
    vi.unstubAllGlobals();
  });

  // WebKit: a tap on a term does not focus it, the article around it keeps the focus.
  it('keeps the line being read when the focused one is the text itself, not a control of it', () => {
    let top = 100;
    layout(() => top);
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    const view = render(<Columns />);
    view.getByRole('region', { name: 'article' }).focus();
    act(() => {
      api.set(true);
      top = -200;
    });
    expect(scrollBy).toHaveBeenCalledWith({ top: -300, behavior: 'instant' });
    view.unmount();
    vi.unstubAllGlobals();
  });

  it('moves the keyboard from "Sbalit model" to the handle and back, only when a button asked', () => {
    layout(() => 0);
    vi.stubGlobal('scrollBy', vi.fn());
    const view = render(<Columns />);
    act(() => {
      api.press();
      api.set(true);
    });
    expect(document.activeElement?.textContent).toBe('handle');
    act(() => {
      api.press();
      api.set(false);
    });
    expect(document.activeElement?.textContent).toBe('collapse');
    (document.activeElement as HTMLElement).blur();
    act(() => api.set(true));
    expect(document.activeElement).toBe(document.body);
    view.unmount();
    vi.unstubAllGlobals();
  });
});
