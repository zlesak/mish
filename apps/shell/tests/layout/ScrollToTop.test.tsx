// @vitest-environment jsdom
// "Nahoru": absent at the top, there after about two window heights, smooth by default and at once with reduced motion.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { ScrollToTop, scrollToTop } from '../../src/layout/ScrollToTop';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function setup(reduced = false) {
  const i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  const scrollTo = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
  vi.stubGlobal('innerHeight', 800);
  render(
    <I18nextProvider i18n={i18n}>
      <ScrollToTop />
    </I18nextProvider>,
  );
  return scrollTo;
}

const scrollTo = (y: number) => {
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true });
  act(() => void fireEvent.scroll(window));
};

describe('ScrollToTop', () => {
  it('shows only after a long scroll and scrolls smoothly to the top', async () => {
    const spy = await setup();
    expect(screen.queryByRole('button', { name: 'Nahoru' })).toBeNull();
    scrollTo(1500); // under two window heights (1600): still hidden
    expect(screen.queryByRole('button', { name: 'Nahoru' })).toBeNull();
    scrollTo(1700);
    fireEvent.click(screen.getByRole('button', { name: 'Nahoru' }));
    expect(spy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    scrollTo(0);
    expect(screen.queryByRole('button', { name: 'Nahoru' })).toBeNull();
  });

  it('jumps at once with reduced motion', async () => {
    const spy = await setup(true);
    scrollTo(1700);
    fireEvent.click(screen.getByRole('button', { name: 'Nahoru' }));
    expect(spy).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });
});

describe('scrollToTop (footer link)', () => {
  it('scrolls to the top and focuses the main content', async () => {
    const spy = await setup();
    const main = document.createElement('main');
    main.id = 'main-content';
    main.tabIndex = -1;
    document.body.append(main);
    scrollToTop();
    expect(spy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    expect(document.activeElement).toBe(main);
    main.remove();
  });
});
