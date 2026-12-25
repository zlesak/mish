// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { CookieNotice } from '../../src/cookies/CookieNotice';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('cookie notice: the room it keeps at the bottom', () => {
  // #700: reading a size inside the observer lays the page out in the frame of the report, which can change the bar's
  // width (a scrollbar appears): the page then reports a "ResizeObserver loop" error.
  it('takes the height from the report without measuring, and writes it only when it changed', () => {
    let callback: (entries: unknown[]) => void = () => undefined;
    const observe = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(onResize: (entries: unknown[]) => void) {
          callback = onResize;
        }
        observe = observe;
        disconnect = () => undefined;
      },
    );
    const report = (height: number) =>
      act(() => callback([{ borderBoxSize: [{ blockSize: height, inlineSize: 1280 }] }]));
    const row = () => document.documentElement.style.getPropertyValue('--mish-cookie-bar-height');
    render(
      <I18nextProvider i18n={i18n}>
        <CookieNotice />
      </I18nextProvider>,
    );
    const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(48);
    const write = vi.spyOn(document.documentElement.style, 'setProperty');
    // The bar itself is watched: its text wraps with the width.
    expect(observe.mock.calls).toEqual([[document.querySelector('section, aside, [role="region"]')]]);
    report(0);
    act(() => callback([{ borderBoxSize: [] }]));
    report(80.6);
    report(80.6);
    expect(row()).toBe('81px');
    expect(write).toHaveBeenCalledTimes(1);
    expect(offsetHeight).not.toHaveBeenCalled();
  });
});

describe('cookie notice: a low strip at the bottom edge (#661)', () => {
  it('"Rozumím" gives the keyboard to the content, without scrolling it', () => {
    localStorage.clear();
    const view = render(
      <I18nextProvider i18n={i18n}>
        <main id="main-content" tabIndex={-1}>
          content
        </main>
        <CookieNotice />
      </I18nextProvider>,
    );
    const main = screen.getByRole('main');
    const focus = vi.spyOn(main, 'focus');
    fireEvent.click(screen.getByRole('button', { name: i18n.t('shell:cookies.ok') }));
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(main);
    view.unmount();
  });

  it('is attached to the edges, leaves exactly its height free and is not printed', () => {
    // Without comments: the rules alone are checked.
    const css = readFileSync(
      path.join(import.meta.dirname, '../../src/cookies/CookieNotice.module.css'),
      'utf8',
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.bar\s*\{[^}]*position: fixed;\s*inset: auto 0 0;/);
    expect(css).toMatch(/padding-block-end: var\(--mish-cookie-bar-height, 0\);/);
    expect(css).toMatch(/@media print\s*\{[\s\S]*\.bar\s*\{\s*display: none;/);
  });
});
