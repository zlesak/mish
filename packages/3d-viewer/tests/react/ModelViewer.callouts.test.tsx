import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { useEffect, useState } from 'react';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AreaAnchor } from '../../src/scene/areaAnchors';
import { layoutCallouts } from '../../src/scene/calloutLayout';
import { maskOutline } from '../../src/scene/calloutOutline';
import type { CalloutFrame } from '../../src/scene/CalloutTracker';
import type { SceneCallbacks } from '../../src/scene/types';
import { renderWithI18n } from '../i18n';
import type { ViewerArea } from '../../src/react/areas';
import { CALLOUTS_STORAGE_KEY } from '../../src/react/AreaCallouts';
import { ModelViewer, type ModelViewerProps } from '../../src/react/ModelViewer';

// #286 area callouts (MOD-024, MOD-025): the toggle and its remembered choice, the key L, labels over the canvas, a click
// on a label, cancelling on a texture or model switch, and – above all – no callouts, no anchors, no toggle and no key
// in a quiz. The scene is replaced by a recording stand-in (jsdom has no WebGL, no worker): what the viewer asks the
// controller for is what is checked; the frames the scene would report are injected.

const sc = vi.hoisted(() => ({
  callbacks: null as null | SceneCallbacks,
  anchorRequests: [] as {
    modelId: string;
    textureId: string;
    areas: { key: string; color: string }[];
    signal?: AbortSignal;
  }[],
  tracked: [] as { modelId: string; anchors: readonly AreaAnchor[] }[],
  onFrame: null as null | ((frame: CalloutFrame) => void),
  clears: 0,
  selected: [] as (string | null)[],
  hold: false,
}));

vi.mock('../../src/scene/ViewerController', () => ({
  ViewerController: class {
    constructor(callbacks: SceneCallbacks) {
      sc.callbacks = callbacks;
    }
    init() {
      return new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    getCameraActions() {
      return null;
    }
    sync() {}
    applyMaskToMainTexture() {
      return Promise.resolve();
    }
    focusSelectedArea() {
      return Promise.resolve(false);
    }
    retryHighlight() {
      return false;
    }
    setMaskOpacity() {}
    setBackground() {
      return Promise.resolve();
    }
    restoreDefaultBackground() {
      return Promise.resolve();
    }
    cancelLoading() {}
    dispose() {}
    computeAreaAnchors(
      modelId: string,
      textureId: string,
      areas: { key: string; color: string }[],
      signal?: AbortSignal,
    ): Promise<AreaAnchor[] | null> {
      sc.anchorRequests.push({ modelId, textureId, areas, ...(signal ? { signal } : {}) });
      if (sc.hold) return new Promise(() => undefined);
      return Promise.resolve(
        areas.map((area, i) => ({
          key: area.key,
          point: [0, 0, 0],
          normal: [0, 0, 1],
          surfaceNormal: [0, 0, 1],
          surface: i + 1,
          triangles: 1,
        })),
      );
    }
    setCallouts(modelId: string, anchors: readonly AreaAnchor[], onFrame: (frame: CalloutFrame) => void) {
      sc.tracked.push({ modelId, anchors });
      sc.onFrame = onFrame;
    }
    clearCallouts() {
      sc.clears++;
    }
    setCalloutSelected(key: string | null) {
      sc.selected.push(key);
    }
  },
}));

const NAME = 'Popisky oblastí';
const areas: ViewerArea[] = [
  { textureId: 'mask', color: '#ff0000', label: 'Hlavice' },
  { textureId: 'mask', color: '#00ff00', label: 'Krček' },
  { textureId: 'other', color: '#0000ff', label: 'Tělo' },
];
const models = [{ id: 'm1', url: '/m1.glb', mainTextureUrl: '/main.png' }];

const frameOf = (...keys: string[]): CalloutFrame => ({
  width: 600,
  height: 450,
  items: keys.map((key, i) => ({ key, x: 120 + 160 * i, y: 100 + 60 * i, facing: 1 })),
});
// The tracker sends the layout with each frame (it lives in the callouts' on-demand chunk, #454).
const inject = (frame: CalloutFrame) => act(() => sc.onFrame?.({ layout: layoutCallouts, ...frame }));

const TEXTURES = [
  { id: null, label: 'Povrch' },
  { id: 'mask', label: 'Maska' },
  { id: 'other', label: 'Jiná' },
];
const setHarness = vi.hoisted(() => ({ current: null as null | ((props: Record<string, unknown>) => void) }));

/** The viewer with a host's props that the test can change later (a rerender keeps the i18n provider this way). */
function Harness({ initial }: { initial: Partial<ModelViewerProps> }) {
  const [props, setProps] = useState(initial);
  useEffect(() => {
    setHarness.current = (next) => setProps((previous) => ({ ...previous, ...next }));
  }, []);
  return (
    <ModelViewer
      models={models}
      activeModelId="m1"
      activeTextureId="mask"
      textures={TEXTURES}
      onTextureChange={() => undefined}
      areas={areas}
      areaCallouts
      detectWebGL2={() => true}
      {...props}
    />
  );
}

async function viewer(props: Partial<ModelViewerProps> = {}) {
  const result = await renderWithI18n(<Harness initial={props} />);
  const canvas = await screen.findByRole('application');
  // The scene has drawn the model: callouts may anchor on it.
  await waitFor(() => expect(sc.callbacks).not.toBeNull());
  await act(async () => {
    sc.callbacks?.onModelRendered?.('m1');
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  const update = (next: Partial<ModelViewerProps>) => act(() => setHarness.current?.(next));
  return { ...result, canvas, update };
}

const toggle = () => screen.queryByRole('button', { name: NAME });
const layer = () => screen.queryByTestId('area-callouts');
const labels = () => [...document.querySelectorAll<HTMLElement>('[data-area-key]')];
const press = (target: Element, key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => void target.dispatchEvent(event));
  return event;
};

beforeEach(() => {
  window.localStorage.clear();
  sc.callbacks = null;
  sc.anchorRequests = [];
  sc.tracked = [];
  sc.onFrame = null;
  sc.clears = 0;
  sc.selected = [];
  sc.hold = false;
});
afterEach(() => window.localStorage.clear());

describe('#286 the toggle', () => {
  it('is an icon button "Popisky oblastí" with aria-pressed, off by default, and nothing is computed while off', async () => {
    await viewer();
    const button = toggle()!;
    expect(button).toBeTruthy();
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(layer()).toBeNull();
    expect(sc.anchorRequests).toHaveLength(0);
  });

  it('turning it on computes the anchors of the shown texture once, then follows the camera; the choice is remembered', async () => {
    const user = userEvent.setup();
    await viewer();
    await user.click(toggle()!);
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem(CALLOUTS_STORAGE_KEY)).toBe('1');
    await waitFor(() => expect(sc.tracked).toHaveLength(1));
    // Only the areas of the shown texture ("mask"), by texture and colour.
    expect(sc.anchorRequests).toHaveLength(1);
    expect(sc.anchorRequests[0]).toMatchObject({
      modelId: 'm1',
      textureId: 'mask',
      areas: [
        { key: 'mask|#ff0000', color: '#ff0000' },
        { key: 'mask|#00ff00', color: '#00ff00' },
      ],
    });
    expect(sc.tracked[0]!.modelId).toBe('m1');
    expect(sc.tracked[0]!.anchors.map((a) => a.key)).toEqual(['mask|#ff0000', 'mask|#00ff00']);

    await user.click(toggle()!);
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
    expect(window.localStorage.getItem(CALLOUTS_STORAGE_KEY)).toBe('0');
    expect(layer()).toBeNull();
    expect(sc.clears).toBeGreaterThan(0);
  });

  it('a remembered "on" starts on; without storage (it throws) the default holds: off, no crash', async () => {
    window.localStorage.setItem(CALLOUTS_STORAGE_KEY, '1');
    const first = await viewer();
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
    first.unmount();

    sc.callbacks = null;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await viewer();
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
    await userEvent.click(toggle()!);
    // The choice holds for this visit though it cannot be stored.
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
  });

  it('the key L toggles it from the canvas and is named in aria-keyshortcuts, the hint and the tooltip', async () => {
    const { canvas } = await viewer();
    expect(canvas.getAttribute('aria-keyshortcuts')?.split(' ')).toContain('L');
    const hint = document.getElementById(canvas.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toContain('L zapne a vypne popisky oblastí');
    // #452: the "?" help shows the same text, L included.
    await userEvent.click(screen.getByRole('button', { name: 'Nápověda k ovládání' }));
    expect(document.querySelector('[data-toggletip-panel]')?.textContent).toBe(hint.textContent);
    await userEvent.keyboard('{Escape}');
    expect(toggle()!.getAttribute('aria-keyshortcuts')).toBe('L');
    expect(toggle()!.closest('[data-tip-anchor]')!.querySelector('[data-tooltip]')!.textContent).toBe(`${NAME} (L)`);

    const event = press(canvas, 'l');
    expect(event.defaultPrevented).toBe(true);
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
    press(canvas, 'L');
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
    // Not in a field with keys of its own.
    const field = screen.getByRole('combobox', { name: 'Oblasti modelu' });
    press(field, 'l');
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
  });

  it('a host that does not ask (the default), or a texture without named areas, has no toggle and no key', async () => {
    const { canvas, unmount } = await viewer({ areaCallouts: false });
    expect(toggle()).toBeNull();
    expect(canvas.getAttribute('aria-keyshortcuts')?.split(' ')).not.toContain('L');
    const hint = document.getElementById(canvas.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).not.toContain('popisky oblastí');
    press(canvas, 'l');
    expect(layer()).toBeNull();
    unmount();

    await viewer({ activeTextureId: null });
    expect(toggle()).toBeNull();
  });

  it('a scene that failed to show the model offers no toggle and draws no callouts, the remembered choice or not', async () => {
    window.localStorage.setItem(CALLOUTS_STORAGE_KEY, '1');
    await viewer();
    await waitFor(() => expect(toggle()).not.toBeNull());
    act(() =>
      (sc.callbacks as unknown as { onError: (e: Error, c: { modelId: string }) => void }).onError(new Error('boom'), {
        modelId: 'm1',
      }),
    );
    await waitFor(() => expect(toggle()).toBeNull());
    expect(layer()).toBeNull();
    expect(screen.getByRole('application').getAttribute('aria-keyshortcuts')?.split(' ')).not.toContain('L');
  });

  it('without WebGL 2 there is no toggle and no callouts', async () => {
    window.localStorage.setItem(CALLOUTS_STORAGE_KEY, '1');
    await renderWithI18n(
      <ModelViewer models={models} activeModelId="m1" areas={areas} areaCallouts detectWebGL2={() => false} />,
    );
    expect(toggle()).toBeNull();
    expect(layer()).toBeNull();
    expect(sc.anchorRequests).toHaveLength(0);
  });
});

describe('#286 the callouts', () => {
  async function on(props: Partial<ModelViewerProps> = {}) {
    window.localStorage.setItem(CALLOUTS_STORAGE_KEY, '1');
    const result = await viewer(props);
    if (!sc.hold) await waitFor(() => expect(sc.onFrame).not.toBeNull());
    return result;
  }

  it('shows a label with the name of each visible area, over the canvas, hidden from assistive technology', async () => {
    await on();
    inject(frameOf('mask|#ff0000', 'mask|#00ff00'));
    expect(labels().map((l) => l.textContent)).toEqual(['Hlavice', 'Krček']);
    expect(layer()!.getAttribute('aria-hidden')).toBe('true');
    // Not in the tab order, not buttons: the area list is the keyboard way.
    for (const label of labels()) {
      expect(label.hasAttribute('tabindex')).toBe(false);
      expect(label.matches('button, a, input, [role]')).toBe(false);
    }
    // #302: no leader lines across the canvas (no SVG); each label is the shared callout: a point, a line and a chip.
    expect(layer()!.querySelector('svg')).toBeNull();
    for (const label of labels()) expect(label.querySelectorAll(':scope > span')).toHaveLength(3);
    // The point has the colour of the area.
    expect(labels()[0]!.style.getPropertyValue('--callout-dot')).toBe('#ff0000');
    expect(labels()[1]!.style.getPropertyValue('--callout-dot')).toBe('#00ff00');
  });

  it('an area that is not visible now (turned away, hidden) has no label', async () => {
    await on();
    inject(frameOf('mask|#ff0000'));
    expect(labels().map((l) => l.textContent)).toEqual(['Hlavice']);
    inject(frameOf());
    expect(labels()).toHaveLength(0);
  });

  it('a click on a label selects the area like the list: announced, onAreaSelect, selected label marked, priority told to the scene', async () => {
    const onAreaSelect = vi.fn();
    await on({ onAreaSelect });
    inject(frameOf('mask|#ff0000', 'mask|#00ff00'));
    const user = userEvent.setup();
    await user.click(labels()[1]!);
    expect(onAreaSelect).toHaveBeenCalledWith(areas[1], undefined);
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toContain('Vybraná oblast: Krček');
    await waitFor(() => expect(labels()[1]!.getAttribute('data-selected')).toBe('true'));
    expect(labels()[0]!.hasAttribute('data-selected')).toBe(false);
    expect(sc.selected.at(-1)).toBe('mask|#00ff00');
  });

  it('#453: the layer says whether the dots are those of an area-ID pass of the view on screen (data-settled)', async () => {
    await on();
    const layer = () => document.querySelector('[data-testid="area-callouts"]')!;
    inject(frameOf('mask|#ff0000'));
    expect(layer().getAttribute('data-settled')).toBe('false');
    inject({ ...frameOf('mask|#ff0000'), settled: true });
    expect(layer().getAttribute('data-settled')).toBe('true');
    inject({ ...frameOf(), settled: true });
    expect(layer().getAttribute('data-settled')).toBe('true');
  });

  it('chips sit at their point (a transform to it), above it, with a short line; they do not overlap, whatever the anchors', async () => {
    await on();
    inject({
      width: 600,
      height: 450,
      items: ['mask|#ff0000', 'mask|#00ff00'].map((key, i) => ({ key, x: 300 + i * 10, y: 220, facing: 1 })),
    });
    const spot = (l: HTMLElement) =>
      l.style.transform
        .match(/translate\((-?[\d.]+)px, (-?[\d.]+)px\)/)!
        .slice(1)
        .map(Number);
    expect(labels().map(spot)).toEqual([
      [300, 220],
      [310, 220],
    ]);
    // The first is above its point; the second cannot be there too (it would overlap): below, or at the other side.
    const chip = (l: HTMLElement) => l.querySelector<HTMLElement>('span:last-child')!;
    expect(labels()[0]!.className).toMatch(/up/);
    for (const label of labels()) {
      expect(chip(label).style.maxInlineSize).toMatch(/^\d+(\.\d+)?px$/);
      expect(label.style.getPropertyValue('--callout')).toMatch(/^\d+(\.\d+)?px$/);
    }
    expect(labels()[1]!.className !== labels()[0]!.className).toBe(true);
  });

  it('#454 at rest with the model’s outline: the chip goes outside the model, a slanted line joins it to its dot', async () => {
    await on();
    // The model: a block in the middle of the canvas (200..400 × 125..325 CSS px), a mask of 10 px pixels.
    const mask = new Uint8Array(60 * 45);
    for (let y = 12; y < 32; y++) mask.fill(1, y * 60 + 20, y * 60 + 40);
    const outline = maskOutline(mask, 60, 45, 10, 10);
    const item = { key: 'mask|#ff0000', x: 380, y: 220, facing: 1 };
    inject({ width: 600, height: 450, items: [item], settled: true, outline });
    const label = labels()[0]!;
    expect(label.dataset['outside']).toBe('right');
    // The dot stays where it is; the chip is moved right of the model, its vertical line is not used.
    expect(label.style.transform).toBe('translate(380px, 220px)');
    expect(label.style.getPropertyValue('--callout')).toBe('0px');
    const chip = label.querySelector<HTMLElement>('span:last-child')!;
    const [dx, dy] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(chip.style.transform)!.slice(1).map(Number);
    expect(380 + dx!).toBeGreaterThanOrEqual(400);
    const line = document.querySelector<SVGLineElement>('[data-testid="area-callouts"] svg line')!;
    expect(line.getAttribute('data-leader')).toBe('mask|#ff0000');
    expect([line.getAttribute('x1'), line.getAttribute('y1')]).toEqual(['380', '220']);
    // The line ends at the middle of the chip's edge facing the dot.
    expect(Number(line.getAttribute('x2'))).toBeCloseTo(380 + dx!);
    expect(Number(line.getAttribute('y2'))).toBeGreaterThan(220 + dy!);
    // The layer and its lines take no pointer input (the chip does, through StageCallout).
    expect(line.closest('svg')!.getAttribute('class')).toMatch(/leaders/);

    // The camera moves (no outline): the chip follows its dot – the same offset, no new layout.
    inject({ width: 600, height: 450, items: [{ ...item, x: 370, y: 230 }] });
    const moved = labels()[0]!.querySelector<HTMLElement>('span:last-child')!.style.transform;
    expect(moved).toBe(chip.style.transform);
    expect(labels()[0]!.dataset['outside']).toBe('right');
    expect(document.querySelector('[data-testid="area-callouts"] svg line')!.getAttribute('x1')).toBe('370');
  });

  it('#454 a chip left of or above the model is moved from its corner on the line’s side; the selected line is marked', async () => {
    await on();
    // The model: a block in the middle (200..400 × 125..325 CSS px).
    const mask = new Uint8Array(60 * 45);
    for (let y = 12; y < 32; y++) mask.fill(1, y * 60 + 20, y * 60 + 40);
    const outline = maskOutline(mask, 60, 45, 10, 10);
    const offset = (label: HTMLElement) =>
      /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/
        .exec(label.querySelector<HTMLElement>('span:last-child')!.style.transform)!
        .slice(1)
        .map(Number);
    const leader = () => document.querySelector<SVGLineElement>('[data-testid="area-callouts"] svg line')!;
    const end = () => ['x1', 'y1', 'x2', 'y2'].map((n) => Number(leader().getAttribute(n)));

    // Near the left edge: the chip's right edge (its corner on the line's side) is where the line ends.
    inject({
      width: 600,
      height: 450,
      items: [{ key: 'mask|#ff0000', x: 215, y: 220, facing: 1 }],
      settled: true,
      outline,
    });
    let label = labels()[0]!;
    expect(label.dataset['outside']).toBe('left');
    expect(label.className).toMatch(/left/);
    const [x1, , x2] = end();
    expect(offset(label)[0]).toBeCloseTo(x2! - x1!);
    expect(offset(label)[0]).toBeLessThan(-15);
    // The point and the chip only: no vertical line.
    expect(label.children).toHaveLength(2);

    // Near the top: the chip's bottom edge is where the line ends.
    inject({
      width: 600,
      height: 450,
      items: [{ key: 'mask|#ff0000', x: 300, y: 135, facing: 1 }],
      settled: true,
      outline,
    });
    label = labels()[0]!;
    expect(label.dataset['outside']).toBe('up');
    expect(label.className).toMatch(/up/);
    const [, y1, , y2] = end();
    expect(offset(label)[1]).toBeCloseTo(y2! - y1!);
    expect(offset(label)[1]).toBeLessThan(-15);

    expect(leader().hasAttribute('data-selected')).toBe(false);
    await userEvent.setup().click(label);
    await waitFor(() => expect(leader().getAttribute('data-selected')).toBe('true'));
    // The selected line is drawn thicker (the stylesheet), like the selected vertical line.
    const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
    expect(css).toMatch(
      /\.leaders line\[data-selected\] \{\s*stroke-width: calc\(2 \* var\(--mish-border-width-strong\)\);/,
    );
  });

  it('#454 without room outside the model the chip stays next to its dot with the vertical line, and no slanted one', async () => {
    await on();
    const outline = maskOutline(new Uint8Array(4).fill(1), 2, 2, 300, 225);
    inject({
      width: 600,
      height: 450,
      items: [{ key: 'mask|#ff0000', x: 300, y: 220, facing: 1 }],
      settled: true,
      outline,
    });
    const label = labels()[0]!;
    expect(label.dataset['outside']).toBeUndefined();
    expect(label.style.getPropertyValue('--callout')).toMatch(/^[1-9]\d*(\.\d+)?px$/);
    expect(document.querySelectorAll('[data-testid="area-callouts"] svg line')).toHaveLength(0);
  });

  it('a point at the canvas edge: the chip ends at the point (no shift) and stays inside the canvas', async () => {
    await on();
    inject({ width: 600, height: 450, items: [{ key: 'mask|#ff0000', x: 598, y: 220, facing: 1 }] });
    const label = labels()[0]!;
    expect(label.style.transform).toBe('translate(598px, 220px)');
    expect(label.className).toMatch(/left/);
    expect(label.querySelector<HTMLElement>('span:last-child')!.style.transform).toBe('translateX(0px)');
  });

  it('a point crossing the canvas centre: the chip keeps the side it had (no jump while the model turns)', async () => {
    await on();
    const at = (x: number) =>
      inject({ width: 600, height: 450, items: [{ key: 'mask|#ff0000', x, y: 220, facing: 1 }] });
    await at(290);
    expect(labels()[0]!.className).toMatch(/right/);
    await at(310);
    expect(labels()[0]!.className).toMatch(/right/);
    expect(labels()[0]!.className).not.toMatch(/left/);
  });

  it('a chip that keeps its side near the edge is shifted into the canvas: its translateX is negative, the line stays', async () => {
    await on();
    const at = (x: number) =>
      inject({ width: 600, height: 450, items: [{ key: 'mask|#ff0000', x, y: 220, facing: 1 }] });
    await at(200);
    expect(labels()[0]!.className).toMatch(/right/);
    await at(570);
    const label = labels()[0]!;
    expect(label.className).toMatch(/right/);
    expect(label.style.transform).toBe('translate(570px, 220px)');
    expect(label.querySelector<HTMLElement>('span:last-child')!.style.transform).toMatch(
      /^translateX\(-\d+(\.\d+)?px\)$/,
    );
  });

  it('#451 chips keep clear of the chrome: the rail, the view cube and the camera panel are measured over the canvas', async () => {
    // jsdom has no layout: the layer covers the canvas (600 × 450) from (10, 20), the camera panel lies at its bottom right.
    const rects = new Map<string, DOMRect>([
      ['layer', new DOMRect(10, 20, 600, 450)],
      ['panel', new DOMRect(10 + 440, 20 + 330, 150, 110)],
    ]);
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.matches('[data-testid="area-callouts"]')) return rects.get('layer')!;
      if (this.matches('[data-camera-panel]')) return rects.get('panel')!;
      return new DOMRect(0, 0, 0, 0);
    });
    try {
      await on();
      // The chrome the layout keeps clear of is marked: the comboboxes, the appearance toggles and panel, the cube, the panel.
      expect(document.querySelector('[data-camera-panel]')!.hasAttribute('data-callout-obstacle')).toBe(true);
      expect(screen.getByRole('group', { name: 'Pohledy z os X, Y a Z' }).hasAttribute('data-callout-obstacle')).toBe(
        true,
      );
      // The panel's button and its open content; the wrapper around them takes no room of its own.
      expect(screen.getByTestId('specimen-panel').querySelectorAll('[data-callout-obstacle]')).toHaveLength(2);
      expect(document.querySelectorAll('[data-callout-obstacle]').length).toBeGreaterThanOrEqual(5);
      const at = (x: number, y: number) =>
        inject({ width: 600, height: 450, items: [{ key: 'mask|#ff0000', x, y, facing: 1 }] });
      // Left of the centre the chip goes right, and keeps that side while it is free…
      await at(200, 380);
      expect(labels()[0]!.className).toMatch(/right/);
      // …but to the right of (420, 380) it would lie under the camera panel: it goes to the left of its point instead.
      await at(420, 380);
      expect(labels()[0]!.className).toMatch(/left/);
      expect(labels()[0]!.className).toMatch(/up/);
    } finally {
      spy.mockRestore();
    }
  });

  it('#451 the chrome is measured again when it changes (the camera panel folded or unfolded), not only once', async () => {
    let panel = new DOMRect(0, 0, 0, 0);
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.matches('[data-testid="area-callouts"]')) return new DOMRect(0, 0, 600, 450);
      if (this.matches('[data-camera-panel]')) return panel;
      return new DOMRect(0, 0, 0, 0);
    });
    try {
      await on();
      const at = (x: number, y: number) =>
        inject({ width: 600, height: 450, items: [{ key: 'mask|#ff0000', x, y, facing: 1 }] });
      await at(200, 380);
      await at(420, 380);
      // No panel measured yet: the chip keeps its side.
      expect(labels()[0]!.className).toMatch(/right/);
      // The panel is folded or unfolded (its toggle changes data-open) and now has a box over the chip's place: the chip moves.
      panel = new DOMRect(440, 330, 150, 110);
      await userEvent.setup().click(screen.getByRole('button', { name: /ovládání modelu/ }));
      await waitFor(() => expect(labels()[0]!.className).toMatch(/left/));
    } finally {
      spy.mockRestore();
    }
  });

  it('#451 the chrome is not measured per camera frame (labels coming and going), and the observers stop on unmount', async () => {
    // Only the observer of the chrome counts (the viewer has others): the one that observes the callout layer.
    const roDisconnects = vi.fn();
    class StubResizeObserver {
      private chrome = false;
      observe(element: Element) {
        if (element.matches('[data-testid="area-callouts"]')) this.chrome = true;
      }
      unobserve() {}
      disconnect() {
        if (this.chrome) roDisconnects();
        this.chrome = false;
      }
    }
    vi.stubGlobal('ResizeObserver', StubResizeObserver);
    const moDisconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    let chromeMeasures = 0;
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.matches('[data-callout-obstacle]')) chromeMeasures++;
      if (this.matches('[data-testid="area-callouts"]')) return new DOMRect(0, 0, 600, 450);
      return new DOMRect(0, 0, 0, 0);
    });
    try {
      const { unmount } = await on();
      inject(frameOf('mask|#ff0000', 'mask|#00ff00'));
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      const before = chromeMeasures;
      expect(before).toBeGreaterThan(0);
      // 30 camera frames, the labels moving, one of them coming and going: none of it is a reason to measure.
      for (let i = 0; i < 30; i++) {
        const keys = i % 2 ? ['mask|#ff0000'] : ['mask|#ff0000', 'mask|#00ff00'];
        inject({
          width: 600,
          height: 450,
          items: keys.map((key, j) => ({ key, x: 100 + i * 5 + j * 150, y: 200 + j * 40, facing: 1 })),
        });
      }
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(labels().length).toBeGreaterThan(0);
      expect(chromeMeasures).toBe(before);
      const roBefore = roDisconnects.mock.calls.length;
      const moBefore = moDisconnect.mock.calls.length;
      unmount();
      expect(roDisconnects.mock.calls.length).toBeGreaterThan(roBefore);
      expect(moDisconnect.mock.calls.length).toBeGreaterThan(moBefore);
    } finally {
      spy.mockRestore();
      moDisconnect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("switching to another texture cancels the running computation and shows the new texture's areas", async () => {
    sc.hold = true;
    const { update } = await on();
    await waitFor(() => expect(sc.anchorRequests).toHaveLength(1));
    const first = sc.anchorRequests[0]!;
    expect(first.signal!.aborted).toBe(false);

    sc.hold = false;
    const clearsBefore = sc.clears;
    update({ activeTextureId: 'other' });
    await waitFor(() => expect(first.signal!.aborted).toBe(true));
    await waitFor(() => expect(sc.anchorRequests).toHaveLength(2));
    expect(sc.anchorRequests[1]).toMatchObject({ textureId: 'other', areas: [{ key: 'other|#0000ff' }] });
    expect(sc.clears).toBeGreaterThan(clearsBefore);
    await waitFor(() => expect(sc.tracked.at(-1)!.anchors.map((a) => a.key)).toEqual(['other|#0000ff']));
    inject(frameOf('other|#0000ff'));
    expect(labels().map((l) => l.textContent)).toEqual(['Tělo']);
  });

  it('switching to another model cancels the computation and clears the callouts until that model is drawn', async () => {
    sc.hold = true;
    const { update } = await on();
    await waitFor(() => expect(sc.anchorRequests).toHaveLength(1));
    const first = sc.anchorRequests[0]!;
    sc.hold = false;
    update({ models: [...models, { id: 'm2', url: '/m2.glb' }], activeModelId: 'm2' });
    await waitFor(() => expect(first.signal!.aborted).toBe(true));
    // m2 is not drawn yet: nothing is anchored on it.
    expect(sc.anchorRequests.filter((r) => r.modelId === 'm2')).toHaveLength(0);
    await act(async () => {
      sc.callbacks?.onModelRendered?.('m2');
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await waitFor(() => expect(sc.anchorRequests.filter((r) => r.modelId === 'm2')).toHaveLength(1));
  });

  it('leaving the page cancels the computation and stops the tracking', async () => {
    sc.hold = true;
    const { unmount } = await on();
    await waitFor(() => expect(sc.anchorRequests).toHaveLength(1));
    const clearsBefore = sc.clears;
    unmount();
    expect(sc.anchorRequests[0]!.signal!.aborted).toBe(true);
    expect(sc.clears).toBeGreaterThan(clearsBefore);
  });

  it('a chapter (no texture switch) anchors the areas of every texture, one request per texture', async () => {
    await on({ activeTextureId: undefined, textures: undefined, onTextureChange: undefined });
    await waitFor(() => expect(sc.anchorRequests).toHaveLength(2));
    expect(sc.anchorRequests.map((r) => r.textureId).sort()).toEqual(['mask', 'other']);
    await waitFor(() => expect(sc.tracked).toHaveLength(1));
    expect(sc.tracked[0]!.anchors).toHaveLength(3);
  });

  it('only named areas get a callout: an area without a name is not anchored', async () => {
    await on({
      areas: [
        { textureId: 'mask', color: '#ff0000', label: 'Hlavice' },
        { textureId: 'mask', color: '#00ff00' },
      ],
    });
    await waitFor(() => expect(sc.anchorRequests).toHaveLength(1));
    expect(sc.anchorRequests[0]!.areas.map((a) => a.key)).toEqual(['mask|#ff0000']);
  });
});

describe('#286 the layer does not get in the way of the model', () => {
  const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
  const chipCss = readFileSync(
    path.join(import.meta.dirname, '../../../ui/src/patterns/StageCallout/StageCallout.module.css'),
    'utf8',
  );
  const rule = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    return css.slice(start, css.indexOf('}', start));
  };

  it('takes no pointer input except on the chips, so a drag beside a chip still turns the model', () => {
    expect(rule('.callouts')).toContain('pointer-events: none');
    expect(chipCss).toMatch(/\.chip\[data-interactive\] \{[^}]*pointer-events: auto/);
  });

  it('#451 is painted under the chrome: the camera panel, the rail and the view cube are above every chip, the selected one too', () => {
    // The stage's layers, bottom to top: the callouts (their own stacking context, so the selected chip's z-index of 1
    // counts only among the chips), the camera panel, the rail and the view cube (above the panel, VUI R2).
    const level = (name: string) => Number(new RegExp(`--${name}: (\\d+);`).exec(rule('.stage'))?.[1]);
    const callouts = level('callouts-layer');
    const controls = level('controls-layer');
    const rail = level('rail-layer');
    expect([callouts, controls, rail].every(Number.isInteger)).toBe(true);
    expect(callouts).toBeLessThan(controls);
    expect(controls).toBeLessThan(rail);
    // Positioned with a z-index: an unpositioned box paints below every positioned one, whatever the DOM order (the bug).
    expect(rule('.callouts')).toContain('position: relative');
    expect(rule('.callouts')).toContain('z-index: var(--callouts-layer)');
    expect(rule('.controls')).toContain('position: relative');
    expect(rule('.controls')).toContain('z-index: var(--controls-layer)');
    for (const chrome of ['.rail', '.viewCube']) {
      expect(rule(chrome)).toContain('position: relative');
      expect(rule(chrome)).toContain('z-index: var(--rail-layer)');
    }
    // The selected chip is raised only among the chips.
    expect(chipCss).toMatch(
      /\.callout\[data-selected\] \{[^}]*--callout-layer: 1;[^}]*z-index: var\(--callout-layer\)/,
    );
  });

  it('animates only without a preference for less motion', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{[^}]*\.calloutAnchor/);
    expect(rule('.calloutAnchor')).not.toContain('animation');
    expect(rule('.calloutAnchor')).not.toContain('transition');
    expect(chipCss).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*transition: none/);
  });

  it('#302 one look with the landing page: the viewer has no chip, line or dot styles of its own, only the shared ones', () => {
    expect(css).not.toMatch(/calloutLabel|calloutLine|calloutDot|calloutHalo|calloutStroke/);
    expect(chipCss).toContain('background: var(--mish-color-stage-strong)');
    expect(chipCss).toContain('color: var(--mish-color-on-stage)');
    expect(chipCss.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
  });
});

// MOD-024: a quiz must never get a label, an anchor, the button or the key – whatever the host passes and whatever the
// student stored. The stand-in controller is asked for nothing; the same props in a normal mode do draw callouts.
describe('#286 quiz safety (MOD-024)', () => {
  const quizAreas: ViewerArea[] = [
    { textureId: 'mask', color: '#ff0000', label: 'KANAREK-POPISEK', letter: 'A' },
    { textureId: 'mask', color: '#00ff00', label: 'KANAREK-DRUHY', letter: 'B' },
  ];
  const modes: [string, Partial<ModelViewerProps>][] = [
    ['letters', { areaLabels: 'letters' }],
    ['highlightOn shown', { highlightOn: 'shown', areaLabels: 'letters' }],
    ['highlightOn shown with names', { highlightOn: 'shown' }],
  ];

  function everythingOnPage(): string {
    const parts: string[] = [document.body.textContent ?? ''];
    for (const element of document.body.querySelectorAll('*')) {
      for (const attribute of element.getAttributeNames()) parts.push(attribute, element.getAttribute(attribute) ?? '');
    }
    return parts.join('\n');
  }

  it.each(modes)('%s: no layer, label, button, key, anchors or tracking, even when stored on', async (_name, mode) => {
    window.localStorage.setItem(CALLOUTS_STORAGE_KEY, '1');
    const { canvas } = await viewer({
      areas: quizAreas,
      activeTextureId: undefined,
      textures: undefined,
      onTextureChange: undefined,
      ...mode,
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    expect(toggle()).toBeNull();
    expect(screen.queryByRole('button', { name: /popisk/i })).toBeNull();
    expect(layer()).toBeNull();
    expect(labels()).toHaveLength(0);
    expect(sc.anchorRequests).toHaveLength(0);
    expect(sc.tracked).toHaveLength(0);
    expect(sc.onFrame).toBeNull();

    // The key is not a key of the viewer there: not advertised, not handled.
    expect(canvas.getAttribute('aria-keyshortcuts')?.split(' ')).not.toContain('L');
    const hint = document.getElementById(canvas.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).not.toMatch(/popisky/i);
    const event = press(canvas, 'l');
    expect(event.defaultPrevented).toBe(false);
    expect(window.localStorage.getItem(CALLOUTS_STORAGE_KEY)).toBe('1');
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(layer()).toBeNull();
    expect(sc.anchorRequests).toHaveLength(0);
  });

  it('letters mode: the canary name appears nowhere on the page, in any attribute or accessible name', async () => {
    window.localStorage.setItem(CALLOUTS_STORAGE_KEY, '1');
    const user = userEvent.setup();
    await viewer({
      areas: quizAreas,
      areaLabels: 'letters',
      activeTextureId: undefined,
      textures: undefined,
      onTextureChange: undefined,
    });
    await user.click(screen.getByRole('combobox', { name: 'Oblasti modelu' }));
    await user.click(screen.getByRole('option', { name: 'Oblast A' }));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(everythingOnPage()).not.toContain('KANAREK');
  });

  it('turning from names to letters switches a running callout layer off at once', async () => {
    window.localStorage.setItem(CALLOUTS_STORAGE_KEY, '1');
    const { update } = await viewer({ areas: quizAreas });
    await waitFor(() => expect(sc.onFrame).not.toBeNull());
    inject(frameOf('mask|#ff0000'));
    expect(labels()).toHaveLength(1);
    const clears = sc.clears;
    update({ areaLabels: 'letters' });
    await waitFor(() => expect(labels()).toHaveLength(0));
    expect(layer()).toBeNull();
    expect(toggle()).toBeNull();
    expect(sc.clears).toBeGreaterThan(clears);
    expect(everythingOnPage()).not.toContain('KANAREK');
  });

  it("the guard is the viewer's: a host that passes areaCallouts in a quiz mode gets the same page as one that does not", async () => {
    const shape = (root: HTMLElement) =>
      [...root.querySelectorAll('*')].map(
        (e) => `${e.tagName}:${e.getAttribute('role') ?? ''}:${e.getAttribute('aria-label') ?? ''}`,
      );
    const withProp = await viewer({ areas: quizAreas, areaLabels: 'letters' });
    const a = { shape: shape(withProp.container), text: withProp.container.textContent };
    withProp.unmount();
    sc.callbacks = null;
    const without = await viewer({ areas: quizAreas, areaLabels: 'letters', areaCallouts: false });
    expect({ shape: shape(without.container), text: without.container.textContent }).toEqual(a);
  });
});
