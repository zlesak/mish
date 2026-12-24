// @vitest-environment jsdom
// #611: an address with an anchor opens its step at once; only then do links travel smoothly.
import { useRef } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStepScroll } from '../../src/landing/useStory';

function Story() {
  const ref = useRef<HTMLDivElement>(null);
  useStepScroll(ref);
  return (
    <div ref={ref}>
      <div id="intro" data-scene="intro" />
      <div id="quiz" data-scene="quiz" />
    </div>
  );
}

const travels = () => document.documentElement.hasAttribute('data-travel');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.location.hash = '';
});

describe('useStepScroll', () => {
  it('jumps to the step of the address, and turns smooth travel on afterwards', () => {
    vi.useFakeTimers();
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    window.location.hash = '#quiz';
    const { unmount } = render(<Story />);
    expect(into).toHaveBeenCalledExactlyOnceWith({ behavior: 'instant' });
    expect(into.mock.contexts[0]).toBe(document.getElementById('quiz'));
    expect(travels()).toBe(false);
    vi.advanceTimersByTime(100);
    expect(travels()).toBe(true);
    unmount();
    expect(travels()).toBe(false);
  });
});
