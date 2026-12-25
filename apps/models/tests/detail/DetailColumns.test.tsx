// @vitest-environment jsdom
// The two columns of a model's detail (#613): their order, the collapsed column, one column without a model or WebGL 2.
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

  it.each([
    ['without a model to show', false, true],
    ['without WebGL 2', true, false],
  ])('%s: one column, nothing to collapse', (_, scene, gl) => {
    webgl2(gl);
    const { container } = show(scene);
    expect(container.firstElementChild!.hasAttribute('data-plain')).toBe(true);
    expect(toggle()).toBeNull();
    // Without WebGL 2 the viewer's notice and area list stand under the head, before the description.
    if (scene) {
      expect(before(screen.getByRole('heading'), region()!)).toBe(true);
      expect(before(region()!, screen.getByText('description'))).toBe(true);
    } else expect(region()).toBeNull();
  });
});
