import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRef } from 'react';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CameraActions } from '../scene/CameraActions';
import { renderWithI18n } from '../test/i18n';
import { TIP_DELAY_MS } from './useHoverIntent';
import { ViewCube, type ViewCubeHandle } from './ViewCube';

// #287: the view cube on its own – compact, its arrows on the cube's edge, "Výchozí pohled" at the cube, folded by
// default on a narrow stage, and only readable face labels. The stage's width reaches the cube through the CSS
// container query (`--cube-default`); jsdom has no layout, so the tests set that property with a style sheet.

function actions() {
  const calls: string[] = [];
  const op = (name: string) => vi.fn(() => void calls.push(name));
  const a: CameraActions = {
    rotateUp: op('rotateUp'),
    rotateDown: op('rotateDown'),
    rotateLeft: op('rotateLeft'),
    rotateRight: op('rotateRight'),
    zoomIn: op('zoomIn'),
    zoomOut: op('zoomOut'),
    panUp: op('panUp'),
    panDown: op('panDown'),
    panLeft: op('panLeft'),
    panRight: op('panRight'),
    reset: op('reset'),
    view: vi.fn((preset: string, from?: string) => void calls.push(`view:${preset}${from ? `<${from}` : ''}`)),
  };
  return { actions: a, calls };
}

/** What the container query says on a stage narrower than 40rem. */
function narrowStage() {
  const style = document.createElement('style');
  style.textContent = '[data-testid="stage"] > [role="group"] { --cube-default: closed; }';
  document.head.append(style);
  return () => style.remove();
}

let restoreStage: (() => void) | null = null;
afterEach(() => {
  restoreStage?.();
  restoreStage = null;
});

/** A stand-in for ResizeObserver: `resize()` reports the stage again, as the browser does after a width change. */
function observeResizes() {
  const observers: { callback: ResizeObserverCallback; targets: Element[] }[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private entry: { callback: ResizeObserverCallback; targets: Element[] };
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: [] };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.push(target);
      }
      unobserve() {}
      disconnect() {
        this.entry.targets = [];
      }
    },
  );
  return {
    observed: () => observers.flatMap((o) => o.targets),
    resize: () =>
      act(() => {
        for (const o of observers) if (o.targets.length) o.callback([], {} as ResizeObserver);
      }),
  };
}

async function setup() {
  const { actions: a, calls } = actions();
  const ref = createRef<ViewCubeHandle>();
  await renderWithI18n(
    <div data-testid="stage" data-tip-bounds="">
      <ViewCube actions={a} ref={ref} />
    </div>,
  );
  const cube = await screen.findByRole('group', { name: 'Pohledy z os X, Y a Z' });
  return { actions: a, calls, ref, cube };
}

const cameraFrom = (x: number, y: number, z: number) => {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(x, y, z);
  camera.lookAt(0, 0, 0);
  return camera.quaternion.toArray() as [number, number, number, number];
};

const css = () => readFileSync(path.join(import.meta.dirname, 'ModelViewer.module.css'), 'utf8');
/** The body of the first rule with exactly this selector (plain text search). */
const rule = (selector: string, sheet = css()) => {
  const start = sheet.indexOf(`${selector} {`);
  return start < 0 ? undefined : sheet.slice(start + selector.length + 2, sheet.indexOf('}', start));
};
/** The text of the first `@media` / `@container` block with this prelude, up to its closing brace. */
const block = (prelude: string, sheet = css()) => {
  const start = sheet.indexOf(`${prelude} {`);
  if (start < 0) return undefined;
  let depth = 0;
  for (let i = sheet.indexOf('{', start); i < sheet.length; i++) {
    if (sheet[i] === '{') depth++;
    if (sheet[i] === '}' && --depth === 0) return sheet.slice(start, i + 1);
  }
  return undefined;
};

describe('#287 arrows on the cube’s edge and "Výchozí pohled" at the cube', () => {
  it('#287 the four arrows lie in the cube’s own box (no lanes around it), after the faces, then reset and the toggle', async () => {
    const { cube } = await setup();
    const space = screen.getByTestId('view-cube').parentElement!;
    const arrows = [...cube.querySelectorAll<HTMLElement>('[data-arrow]')];
    expect(arrows.map((a) => a.getAttribute('data-arrow'))).toEqual(['up', 'left', 'right', 'down']);
    expect(arrows.every((arrow) => space.contains(arrow))).toBe(true);
    // The accessible names stay: each says where it leads (default 3/4 view: from +Z).
    expect(arrows.map((a) => a.getAttribute('aria-label'))).toEqual([
      'Nahoru: pohled z +Y',
      'Vlevo: pohled z −X',
      'Vpravo: pohled z +X',
      'Dolů: pohled z −Y',
    ]);
    const buttons = within(cube).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('data-axis') ?? b.getAttribute('data-arrow') ?? b.ariaLabel)).toEqual([
      '+x',
      '-x',
      '+y',
      '-y',
      '+z',
      '-z',
      'up',
      'left',
      'right',
      'down',
      'Výchozí pohled',
      'Skrýt kostku pohledů',
    ]);
    // No edge strips of their own any more: the arrows are the cube's edges.
    expect(cube.querySelector('[data-edge]')).toBeNull();
  });

  it('#287 the arrows work by mouse and keyboard (Enter, Space) like before', async () => {
    const user = userEvent.setup();
    const { calls } = await setup();
    await user.click(screen.getByRole('button', { name: 'Vlevo: pohled z −X' }));
    expect(calls).toEqual(['view:-x<+z']);
    act(() => screen.getByRole('button', { name: 'Vlevo: pohled z −Z' }).focus());
    await user.keyboard('{Enter}');
    // Pressed during the first flight: steps on from where that flight goes (−X → −Z).
    expect(calls).toEqual(['view:-x<+z', 'view:-z<-x']);
  });

  it('#287 "Výchozí pohled" at the cube: the reset of the camera panel, with its key R in the tooltip', async () => {
    const user = userEvent.setup();
    const { calls } = await setup();
    const reset = screen.getByRole('button', { name: 'Výchozí pohled' });
    expect(reset.getAttribute('aria-keyshortcuts')).toBe('R');
    fireEvent.pointerEnter(reset.parentElement!, { pointerType: 'mouse' });
    await act(() => new Promise((resolve) => setTimeout(resolve, TIP_DELAY_MS + 50)));
    const tip = reset.parentElement!.querySelector<HTMLElement>('[data-tooltip]')!;
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe('Výchozí pohled (R)');
    await user.click(reset);
    expect(calls).toEqual(['reset']);
  });

  it('#287 after a reset the arrows step from the default view the flight goes to, not from the face on screen', async () => {
    const user = userEvent.setup();
    const { calls, ref } = await setup();
    act(() => ref.current!.turn(cameraFrom(5, 0, 0)));
    await user.click(screen.getByRole('button', { name: 'Výchozí pohled' }));
    await user.click(screen.getByRole('button', { name: 'Vpravo: pohled z +X' }));
    expect(calls).toEqual(['reset', 'view:+x<+z']);
  });
});

describe('#287 folded by default on a narrow stage (container query), the choice remembered', () => {
  it('#287 a wide stage shows the cube open', async () => {
    await setup();
    const toggle = screen.getByRole('button', { name: 'Skrýt kostku pohledů' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Pohled z +Z' })).toBeTruthy();
  });

  it('#287 a stage narrower than 40rem starts with only the orientation icon; a tap opens the cube', async () => {
    restoreStage = narrowStage();
    const user = userEvent.setup();
    const { cube } = await setup();
    const toggle = screen.getByRole('button', { name: 'Zobrazit kostku pohledů' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(cube.getAttribute('data-open')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Pohled z +Z' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Výchozí pohled' })).toBeNull();
    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Skrýt kostku pohledů' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Pohled z +Z' })).toBeTruthy();
  });

  it('#287 until the user chooses, the default follows the stage’s width; then the choice stays', async () => {
    const resizes = observeResizes();
    const user = userEvent.setup();
    const { cube } = await setup();
    expect(resizes.observed()).toContain(screen.getByTestId('stage'));
    expect(cube.getAttribute('data-open')).toBe('true');
    restoreStage = narrowStage();
    resizes.resize();
    expect(cube.getAttribute('data-open')).toBe('false');
    restoreStage();
    resizes.resize();
    expect(cube.getAttribute('data-open')).toBe('true');
    // Folded by hand on a wide stage: it stays folded when the stage narrows and widens again.
    await user.click(screen.getByRole('button', { name: 'Skrýt kostku pohledů' }));
    restoreStage = narrowStage();
    resizes.resize();
    restoreStage();
    restoreStage = null;
    resizes.resize();
    expect(cube.getAttribute('data-open')).toBe('false');
  });

  it('#287 opened again, the cube shows the camera’s current turn at once', async () => {
    const user = userEvent.setup();
    const { ref } = await setup();
    await user.click(screen.getByRole('button', { name: 'Skrýt kostku pohledů' }));
    act(() => ref.current!.turn(cameraFrom(0, 0, 5)));
    await user.click(screen.getByRole('button', { name: 'Zobrazit kostku pohledů' }));
    expect(screen.getByTestId('view-cube').style.transform).toBe(
      'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)',
    );
  });
});

describe('#287 readable face labels', () => {
  const facing = (cube: HTMLElement) =>
    [...cube.querySelectorAll<HTMLElement>('[data-axis]')]
      .filter((face) => face.hasAttribute('data-facing'))
      .map((face) => face.getAttribute('data-axis'));

  it('#287 only the face that looks at the camera shows its label; the others stay blank but keep their names', async () => {
    const { cube, ref } = await setup();
    expect(facing(cube)).toEqual(['+z']);
    act(() => ref.current!.turn(cameraFrom(5, 0, 0)));
    expect(facing(cube)).toEqual(['+x']);
    // Between two faces neither label would be legible.
    act(() => ref.current!.turn(cameraFrom(3, 0, 3)));
    expect(facing(cube)).toEqual([]);
    const names = [...cube.querySelectorAll('[data-axis]')].map((face) => face.getAttribute('aria-label'));
    expect(names).toEqual(['Pohled z +X', 'Pohled z −X', 'Pohled z +Y', 'Pohled z −Y', 'Pohled z +Z', 'Pohled z −Z']);
  });

  it('#287 the top label is turned level when the camera came over the top (it would read upside down)', async () => {
    const { cube, ref } = await setup();
    const label = (axis: string) => cube.querySelector<HTMLElement>(`[data-axis="${axis}"]`)!;
    // Above, a hair towards +Z: the way "up" from +Z arrives, +Y's own top (the +z side) at the bottom of the screen.
    act(() => ref.current!.turn(cameraFrom(0, 5, 0.05)));
    expect(facing(cube)).toEqual(['+y']);
    expect(label('+y').style.getPropertyValue('--label-turn')).toBe('180deg');
    // The fixed top view (a face pressed): +z at the top, the label as it is.
    act(() => ref.current!.turn(cameraFrom(0, 5, -0.05)));
    expect(label('+y').style.getPropertyValue('--label-turn')).toBe('0deg');
  });
});

describe('#287 stylesheet: compact, tokens only, arrows on hover or focus, none for touch', () => {
  it('#287 no px anywhere (rem and --mish-* tokens only)', () => {
    expect(css().replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/\dpx\b/);
  });

  it('#287 smaller than before: a 3rem cube in a 6rem box, the arrows inside it; the block is the box', () => {
    expect(rule('.stage')).toContain('--cube-face: 3rem');
    expect(rule('.stage')).toContain('--cube-box: calc(var(--cube-face) + 2 * var(--cube-arrow))');
    expect(rule('.stage')).toContain('--cube-block: var(--cube-box)');
    // 24 px deep (WCAG 2.5.8).
    expect(rule('.stage')).toContain('--cube-arrow: 1.5rem');
    expect(rule('.cubeArrow')).toContain('min-block-size: var(--cube-arrow)');
  });

  it('#287 the arrows show on hover or focus within the cube, and take the pointer only then', () => {
    expect(rule('.cubeArrow')).toContain('opacity: 0');
    expect(rule('.cubeArrow')).toContain('pointer-events: none');
    const shown = rule('.viewCube:hover .cubeArrow,\n.viewCube:focus-within .cubeArrow');
    expect(shown).toContain('opacity: 1');
    expect(shown).toContain('pointer-events: auto');
  });

  it('#287 for touch (pointer: coarse) the arrows stay hidden and let taps through; a keyboard focus still shows one', () => {
    const coarse = block('@media (pointer: coarse)')!;
    expect(rule('.viewCube:hover .cubeArrow,\n  .viewCube:focus-within .cubeArrow', coarse)).toContain('opacity: 0');
    expect(rule('.viewCube .cubeArrow:focus-visible', coarse)).toContain('opacity: 1');
  });

  it('#287 the stage is a size container; below 40rem the cube defaults to folded, a 2.5rem orientation icon', () => {
    expect(rule('.stage')).toContain('container: stage / inline-size');
    expect(rule('.viewCube')).toContain('--cube-default: open');
    const narrow = block('@container stage (width < 40rem)')!;
    expect(narrow).toContain('--cube-default: closed');
    expect(rule(".viewCube[data-open='false'] .cubeToggle.cubeToggle")).toContain('min-inline-size: 2.5rem');
    expect(rule(".viewCube[data-open='false'] .cubeToggle.cubeToggle")).toContain('min-block-size: 2.5rem');
  });

  it('#287 a label not facing the camera is hidden; the shown one is turned by --label-turn', () => {
    expect(rule('.cubeLabel')).toContain('transform: rotate(var(--label-turn, 0deg))');
    // The label is not a hit target of its own: a pointer (and elementFromPoint) finds the face button itself.
    expect(rule('.cubeLabel')).toContain('pointer-events: none');
    expect(rule('.cubeFace:not([data-facing]) .cubeLabel')).toContain('visibility: hidden');
  });
});
