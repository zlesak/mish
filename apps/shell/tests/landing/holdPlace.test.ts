// @vitest-environment jsdom
// #611: scroll anchoring is off only for the one change the page keeps the reader's place through.
import { afterEach, expect, it, vi } from 'vitest';
import { holdPlace } from '../../src/landing/holdPlace';

const anchoring = () => document.documentElement.style.getPropertyValue('overflow-anchor');
afterEach(() => vi.unstubAllGlobals());

it('switches anchoring off for the change and gives it back once it is laid out', () => {
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => ((frame = callback), 1));
  const release = holdPlace();
  expect(anchoring()).toBe('none');
  release(true);
  expect(anchoring()).toBe('none');
  frame!(0);
  expect(anchoring()).toBe('');
});
