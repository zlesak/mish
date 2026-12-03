// @vitest-environment jsdom
// "Nahoru": absent at the top, there after a long scroll, smooth by default and at once with reduced motion.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { ScrollToTop } from './ScrollToTop';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function setup(reduced = false) {
  const i18n = await createI18n({ namespaces: ['shell'] });
  const scrollTo = vi.fn();
  vi.stubGlobal('scrollTo', scrollTo);
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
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
    scrollTo(900);
    fireEvent.click(screen.getByRole('button', { name: 'Nahoru' }));
    expect(spy).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    scrollTo(0);
    expect(screen.queryByRole('button', { name: 'Nahoru' })).toBeNull();
  });

  it('jumps at once with reduced motion', async () => {
    const spy = await setup(true);
    scrollTo(900);
    fireEvent.click(screen.getByRole('button', { name: 'Nahoru' }));
    expect(spy).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });
});
