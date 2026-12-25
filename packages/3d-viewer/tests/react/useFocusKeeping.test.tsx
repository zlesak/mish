import { renderHook } from '@testing-library/react';
import type { FocusEvent } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useCancelledFocus, useFocusKeeping } from '../../src/react/useFocusKeeping';

function stage() {
  const notices = document.createElement('div');
  const retry = document.createElement('button');
  const tool = document.createElement('button');
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  notices.append(retry);
  document.body.append(notices, tool, canvas);
  return { notices, retry, tool, canvas, noticesRef: { current: notices }, canvasRef: { current: canvas } };
}

afterEach(() => document.body.replaceChildren());

const focused = (element: Element) => ({ target: element }) as unknown as FocusEvent;

describe('useCancelledFocus', () => {
  it('puts the focus on the button of the notice after a cancel', () => {
    const { retry, noticesRef } = stage();
    const { rerender } = renderHook((cancelled) => useCancelledFocus(cancelled, noticesRef), {
      initialProps: false,
    });
    expect(document.activeElement).not.toBe(retry);
    rerender(true);
    expect(document.activeElement).toBe(retry);
  });
});

describe('useFocusKeeping', () => {
  const setup = () => {
    const parts = stage();
    const hook = renderHook(
      (toolsOff) => useFocusKeeping({ cancelled: false, toolsOff, failed: false }, parts.noticesRef, parts.canvasRef),
      { initialProps: false },
    );
    parts.tool.focus();
    hook.result.current.onFocus(focused(parts.tool));
    return { ...parts, ...hook };
  };

  it('passes the focus of a tool shut off to the retry, or to the scene without one', () => {
    const first = setup();
    first.tool.disabled = true;
    first.rerender(true);
    expect(document.activeElement).toBe(first.retry);
    document.body.replaceChildren();
    const second = setup();
    second.retry.remove();
    second.tool.disabled = true;
    second.rerender(true);
    expect(document.activeElement).toBe(second.canvas);
  });

  it('leaves the focus that went elsewhere', () => {
    const { tool, canvas, result, rerender } = setup();
    canvas.focus();
    result.current.onBlur(focused(tool));
    tool.remove();
    rerender(true);
    expect(document.activeElement).toBe(canvas);
  });

  it('leaves the focus on what is hidden while the tools are on', () => {
    const parts = stage();
    const { result, rerender } = renderHook(
      (failed) => useFocusKeeping({ cancelled: false, toolsOff: false, failed }, parts.noticesRef, parts.canvasRef),
      { initialProps: false },
    );
    parts.tool.focus();
    result.current.onFocus(focused(parts.tool));
    parts.tool.setAttribute('hidden', '');
    rerender(true);
    expect(document.activeElement).toBe(parts.tool);
  });
});
