// @vitest-environment jsdom
// What the toolbar tells the stylesheet so that it can stay in the window (#865): its height, and how far a phone's
// keyboard has moved the window over the page. jsdom has no layout: the measures are made up.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nextProvider } from '@mish/i18n';
import { EditorToolbar } from '../../../src/editor/content/EditorToolbar';
import { loadI18n } from '../../render';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('says its height while it stands, and goes with the top of the window over a keyboard, not a pinch zoom', async () => {
  let measured = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        measured = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const viewport = Object.assign(new EventTarget(), { height: window.innerHeight, scale: 1, offsetTop: 0 });
  vi.stubGlobal('visualViewport', viewport);
  const i18n = await loadI18n();
  const view = render(
    <I18nextProvider i18n={i18n}>
      <EditorToolbar
        ready
        tools={[]}
        blockType={{ value: 'p', options: [], onChange() {} }}
        insertItems={[]}
        tableItems={[]}
      />
    </I18nextProvider>,
  );
  const bar = screen.getByRole('toolbar');
  const frame = bar.parentElement!;
  const root = document.documentElement.style;
  Object.defineProperty(bar, 'offsetHeight', { configurable: true, value: 52 });
  measured();
  expect(root.getPropertyValue('--mish-sticky-tools-height')).toBe('52px');

  const move = (next: Partial<typeof viewport>) => {
    Object.assign(viewport, next);
    viewport.dispatchEvent(new Event('scroll'));
    return frame.style.getPropertyValue('--mish-keyboard-top');
  };
  // Half the window under the keyboard.
  expect(move({ height: window.innerHeight / 2, offsetTop: 120 })).toBe('120px');
  // Zoomed in twice: as much of the page is seen, nothing covers it.
  expect(move({ scale: 2 })).toBe('0px');
  expect(move({ scale: 1, height: window.innerHeight, offsetTop: 0 })).toBe('0px');

  view.unmount();
  expect(root.getPropertyValue('--mish-sticky-tools-height')).toBe('');
});
