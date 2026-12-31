// @vitest-environment jsdom
// The two columns of a model's detail (#613): their order, the collapsed column, one column without a model or WebGL 2.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import { DetailColumns } from '../../src/detail/DetailColumns';
import { loadI18n } from '../render';

let i18n: I18n;
let wide = true;
const listeners = new Set<() => void>();
const setWide = (next: boolean) =>
  act(() => {
    wide = next;
    listeners.forEach((listener) => listener());
  });

beforeAll(async () => {
  i18n = await loadI18n();
});
beforeEach(() => {
  wide = true;
  window.matchMedia = ((query: string) => ({
    get matches() {
      return query.includes('64rem') && wide;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  listeners.clear();
  vi.restoreAllMocks();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

const webgl2 = (there: boolean) =>
  vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue((there ? { getExtension: () => null } : null) as never);

const show = (scene: boolean) =>
  render(
    <I18nextProvider i18n={i18n}>
      <DetailColumns head={<h1 tabIndex={-1}>Femur</h1>} scene={scene ? <button>canvas</button> : null}>
        <p>description</p>
      </DetailColumns>
    </I18nextProvider>,
  );
/**
 * As the viewer does at its own width: another button stands for the one that had the focus, and takes it. It hears of
 * the change together with the page, so both switch in one commit – the order that lost the focus.
 */
function SwappingViewer({ keeps }: { keeps: boolean }) {
  const narrow = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => !wide,
  );
  const ref = useRef<HTMLButtonElement>(null);
  const shownRef = useRef(narrow);
  useLayoutEffect(() => {
    if (shownRef.current !== narrow && keeps) ref.current?.focus();
    shownRef.current = narrow;
  });
  return (
    <button ref={ref} key={narrow ? 'bar' : 'panel'}>
      {narrow ? 'bar' : 'panel'}
    </button>
  );
}
const showViewer = (keeps: boolean) =>
  render(
    <I18nextProvider i18n={i18n}>
      <DetailColumns head={<h1 tabIndex={-1}>Femur</h1>} scene={<SwappingViewer keeps={keeps} />} />
    </I18nextProvider>,
  );
const region = () => screen.queryByRole('region', { name: '3D model' });
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const toggle = () => screen.queryByRole('button', { name: /informace o modelu/ });

describe('the columns of a model detail', () => {
  it('wide: the description first, then the scene; narrow: the scene first, the same one', () => {
    webgl2(true);
    show(true);
    const scene = region()!;
    expect(before(screen.getByRole('heading'), scene)).toBe(true);
    screen.getByRole('button', { name: 'canvas' }).focus();
    setWide(false);
    expect(region()).toBe(scene);
    expect(before(scene, screen.getByRole('heading'))).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'canvas' }));
    expect(toggle()).toBeNull();
  });

  it.each([
    ['narrower', true],
    ['wider', false],
  ])('keeps the columns while the scene is in full screen and changes them after it: %s', async (_, from) => {
    webgl2(true);
    wide = from;
    const detail = (full: boolean) => (
      <I18nextProvider i18n={i18n}>
        <DetailColumns
          head={<h1 tabIndex={-1}>Femur</h1>}
          scene={
            <div data-fullscreen={full ? 'fallback' : undefined}>
              <button>full screen</button>
            </div>
          }
        />
      </I18nextProvider>
    );
    const page = render(detail(true));
    const textFirst = () => before(screen.getByRole('heading'), region()!);
    screen.getByRole('button', { name: 'full screen' }).focus();
    setWide(!from);
    expect(textFirst()).toBe(from);
    await act(async () => page.rerender(detail(false)));
    await waitFor(() => expect(textFirst()).toBe(!from));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'full screen' }));
  });

  it('collapses the column and brings it back; the state ends with the wide layout', async () => {
    webgl2(true);
    const { container } = show(true);
    const layout = container.firstElementChild!;
    await userEvent.click(screen.getByRole('button', { name: 'Skrýt informace o modelu' }));
    expect(layout.hasAttribute('data-collapsed')).toBe(true);
    const back = screen.getByRole('button', { name: 'Zobrazit informace o modelu' });
    expect(back.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(back);
    await userEvent.click(back);
    expect(layout.hasAttribute('data-collapsed')).toBe(false);
    await userEvent.click(toggle()!);
    setWide(false);
    setWide(true);
    expect(layout.hasAttribute('data-collapsed')).toBe(false);
  });

  it('gives the keyboard to the heading when the button goes with the wide layout (a tablet turned)', () => {
    webgl2(true);
    show(true);
    toggle()!.focus();
    setWide(false);
    expect(document.activeElement).toBe(screen.getByRole('heading'));
  });

  it('leaves the keyboard on the button the viewer gave it to, when both switch at once', () => {
    webgl2(true);
    showViewer(true);
    screen.getByRole('button', { name: 'panel' }).focus();
    setWide(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'bar' }));
    setWide(true);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'panel' }));
  });

  it('sends nothing but the collapse button to the heading', () => {
    webgl2(true);
    showViewer(false);
    screen.getByRole('button', { name: 'panel' }).focus();
    setWide(false);
    expect(document.activeElement).not.toBe(screen.getByRole('heading'));
  });

  it.each([
    ['without a model to show', false, true],
    ['without WebGL 2', true, false],
  ])('%s: one column, nothing to collapse', (_, scene, gl) => {
    webgl2(gl);
    const { container } = show(scene);
    expect(container.firstElementChild!.hasAttribute('data-plain')).toBe(true);
    // #992: the one column takes the width of a page from the template.
    expect(container.querySelector('[data-page-column]')).not.toBeNull();
    expect(toggle()).toBeNull();
    // Without WebGL 2 the viewer's notice and area list stand under the head, before the description.
    if (scene) {
      expect(before(screen.getByRole('heading'), region()!)).toBe(true);
      expect(before(region()!, screen.getByText('description'))).toBe(true);
    } else expect(region()).toBeNull();
  });
});
