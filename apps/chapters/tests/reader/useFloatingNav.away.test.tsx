// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLACE_KEPT, useFloatingNav } from '../../src/reader/useFloatingNav';

function Bar() {
  const none = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  useFloatingNav(none, none, 's1', false, navRef);
  return (
    <div>
      <nav ref={navRef} />
    </div>
  );
}

const scrollTo = (y: number) =>
  act(() => {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
    window.dispatchEvent(new Event('scroll'));
  });

describe('the floating bar while scrolling back up (#858)', () => {
  /** Where the text column ends on the screen. */
  let end = 5000;
  beforeEach(() => {
    end = 5000;
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 1000 });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ bottom: end }) as DOMRect);
  });
  afterEach(() => vi.restoreAllMocks());

  const away = () => document.querySelector('nav')!.hasAttribute('data-away');

  it('hides up, shows down, and a shake switches neither', () => {
    render(<Bar />);
    expect(away()).toBe(false);
    scrollTo(970);
    expect(away()).toBe(false);
    scrollTo(900);
    expect(away()).toBe(true);
    scrollTo(930);
    scrollTo(910);
    expect(away()).toBe(true);
    scrollTo(980);
    expect(away()).toBe(false);
  });

  it('is shown at the end of the text, also reached upwards', () => {
    render(<Bar />);
    scrollTo(800);
    expect(away()).toBe(true);
    end = 100;
    scrollTo(700);
    expect(away()).toBe(false);
  });

  it('does not count a move that only kept the place', () => {
    render(<Bar />);
    act(() => {
      Object.defineProperty(window, 'scrollY', { configurable: true, value: 600 });
      window.dispatchEvent(new Event(PLACE_KEPT));
      window.dispatchEvent(new Event('scroll'));
    });
    expect(away()).toBe(false);
  });
});
