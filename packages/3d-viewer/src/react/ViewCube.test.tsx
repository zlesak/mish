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
import { CUBE_VIEWS, type ViewOrientation } from './cubeGeometry';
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
    view: vi.fn(
      (preset: string | readonly number[], from?: string) =>
        void calls.push(`view:${typeof preset === 'string' ? preset : preset.join(',')}${from ? `<${from}` : ''}`),
    ),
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

async function setup(orientation?: ViewOrientation) {
  const { actions: a, calls } = actions();
  const ref = createRef<ViewCubeHandle>();
  await renderWithI18n(
    <div data-testid="stage" data-tip-bounds="">
      <ViewCube actions={a} ref={ref} orientation={orientation} />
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
    // #290: 26 views – faces, edges, corners – then the arrows (the tab order of the cube's parts).
    expect(buttons.slice(0, 26).map((b) => b.getAttribute('data-view'))).toEqual(CUBE_VIEWS.map((v) => v.id));
    expect(buttons.slice(26).map((b) => b.getAttribute('data-arrow') ?? b.ariaLabel)).toEqual([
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
    const shown = rule(
      '.viewCube:hover .cubeArrow,\n.viewCube:focus-within .cubeArrow,\n.viewCube[data-near] .cubeArrow',
    );
    expect(shown).toContain('opacity: 1');
    expect(shown).toContain('pointer-events: auto');
  });

  it('#287 for touch (pointer: coarse) the arrows stay hidden and let taps through; a keyboard focus still shows one', () => {
    const coarse = block('@media (pointer: coarse)')!;
    expect(
      rule(
        '.viewCube:hover .cubeArrow,\n  .viewCube:focus-within .cubeArrow,\n  .viewCube[data-near] .cubeArrow',
        coarse,
      ),
    ).toContain('opacity: 0');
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

describe('#290 all 26 views', () => {
  const button = (cube: HTMLElement, id: string) => cube.querySelector<HTMLButtonElement>(`button[data-view="${id}"]`)!;
  const parts = (cube: HTMLElement, id: string) => [...cube.querySelectorAll<HTMLElement>(`[data-view="${id}"]`)];

  it('#290 each of the 26 views has one real button, named by its axes; faces keep their names', async () => {
    const { cube } = await setup();
    const buttons = [...cube.querySelectorAll<HTMLButtonElement>('button[data-view]')];
    expect(buttons).toHaveLength(26);
    const name = (id: string) => button(cube, id).getAttribute('aria-label');
    expect(name('+z')).toBe('Pohled z +Z');
    expect(name('+x+z')).toBe('Pohled z +X +Z');
    expect(name('-x+y-z')).toBe('Pohled z \u2212X +Y \u2212Z');
    expect(new Set(buttons.map((b) => b.getAttribute('aria-label'))).size).toBe(26);
  });

  it('#290 an edge or corner is pressable from every face it touches: 2 parts for an edge, 3 for a corner, 1 for a face', async () => {
    const { cube } = await setup();
    for (const view of CUBE_VIEWS) {
      const count = view.kind === 'face' ? 1 : view.kind === 'edge' ? 2 : 3;
      expect(parts(cube, view.id), view.id).toHaveLength(count);
    }
    // The copies are for the pointer only: no second button or tab stop, hidden from assistive technology.
    const copies = [...cube.querySelectorAll<HTMLElement>('span[data-view]')];
    expect(copies).toHaveLength(12 + 16);
    expect(copies.every((c) => c.getAttribute('aria-hidden') === 'true' && c.tabIndex < 0)).toBe(true);
  });

  it('#290 pressing an edge or a corner – the button or a copy on another face – flies the camera there', async () => {
    const user = userEvent.setup();
    const { calls, cube } = await setup();
    await user.click(button(cube, '+x+z'));
    await user.click(parts(cube, '-x+y-z').find((p) => p.tagName === 'SPAN')!);
    await user.click(button(cube, '-y-z'));
    expect(calls).toEqual(['view:1,0,1', 'view:-1,1,-1', 'view:0,-1,-1']);
    // Faces are the presets as before.
    await user.click(button(cube, '-x'));
    expect(calls.at(-1)).toBe('view:-x');
  });

  it('#290 a press steps the arrows from where the flight goes: an edge view leaves the arrows at the face it is nearest', async () => {
    const user = userEvent.setup();
    const { calls, ref, cube } = await setup();
    await user.click(button(cube, '+x+z'));
    // The flight is on its way to +X+Z (45° between the faces); a following arrow press steps on from a neighbour face.
    act(() => ref.current!.turn(cameraFrom(1, 0, 1)));
    await user.click(screen.getByRole('button', { name: /^Vpravo: pohled z/ }));
    expect(calls).toHaveLength(2);
  });

  it('#290 the view the camera looks from is highlighted on all its parts and aria-current on its button', async () => {
    const { cube, ref } = await setup();
    expect(cube.querySelector('[data-current]')).toBeNull();
    act(() => ref.current!.turn(cameraFrom(1, 0, 1)));
    expect(parts(cube, '+x+z').every((p) => p.hasAttribute('data-current'))).toBe(true);
    expect([...cube.querySelectorAll('[data-current]')]).toHaveLength(2);
    expect(button(cube, '+x+z').getAttribute('aria-current')).toBe('true');
    act(() => ref.current!.turn(cameraFrom(0, 0, 5)));
    expect([...cube.querySelectorAll('[data-current]')].map((p) => p.getAttribute('data-view'))).toEqual(['+z']);
    expect(cube.querySelector('[aria-current]')).toBe(button(cube, '+z'));
    // Between views nothing is current; a view that was left is cleared.
    act(() => ref.current!.turn(cameraFrom(1, 0.4, 1.7)));
    expect(cube.querySelector('[data-current]')).toBeNull();
    expect(cube.querySelector('[aria-current]')).toBeNull();
  });

  it('#290 a pointer over any part lights all parts of that view; leaving clears it', async () => {
    const { cube } = await setup();
    const copy = parts(cube, '+x+y').find((p) => p.tagName === 'SPAN')!;
    fireEvent.pointerEnter(copy, { pointerType: 'mouse' });
    expect(parts(cube, '+x+y').every((p) => p.hasAttribute('data-hot'))).toBe(true);
    expect(cube.querySelectorAll('[data-hot]')).toHaveLength(2);
    fireEvent.pointerLeave(copy, { pointerType: 'mouse' });
    expect(cube.querySelector('[data-hot]')).toBeNull();
  });

  it('#290 the pointer’s highlight is void once the cube turns (the parts move under a resting pointer); the focus’s stays', async () => {
    const { cube, ref } = await setup();
    const copy = parts(cube, '+x+y').find((p) => p.tagName === 'SPAN')!;
    fireEvent.pointerEnter(copy, { pointerType: 'mouse' });
    expect(cube.querySelector('[data-hot]')).not.toBeNull();
    act(() => ref.current!.turn(cameraFrom(5, 0, 0)));
    expect(cube.querySelector('[data-hot]')).toBeNull();
    act(() => button(cube, '-y').focus());
    act(() => ref.current!.turn(cameraFrom(0, 0, 5)));
    expect(button(cube, '-y').hasAttribute('data-hot')).toBe(true);
  });

  it('#290 the caption names an edge (no key) and a face with its key', async () => {
    await setup();
    const cube = screen.getByRole('group', { name: 'Pohledy z os X, Y a Z' });
    const caption = () => cube.querySelector<HTMLElement>('[data-tooltip]')!;
    act(() => button(cube, '+x+z').focus());
    expect(caption().hidden).toBe(false);
    expect(caption().textContent).toBe('Pohled z +X +Z');
    act(() => button(cube, '+x').focus());
    expect(caption().textContent).toBe('Pohled z +X (B)');
  });
});

describe('#290 keyboard: one tab stop, arrows between the 26 views', () => {
  const button = (cube: HTMLElement, id: string) => cube.querySelector<HTMLButtonElement>(`button[data-view="${id}"]`)!;

  it('#290 only one of the 26 buttons is in the tab order (the front face first); the arrows and tools stay as before', async () => {
    const { cube } = await setup();
    const stops = [...cube.querySelectorAll<HTMLButtonElement>('button[data-view]')].filter((b) => b.tabIndex === 0);
    expect(stops.map((b) => b.getAttribute('data-view'))).toEqual(['+z']);
    expect([...cube.querySelectorAll<HTMLElement>('[data-arrow]')].every((a) => a.tabIndex === 0)).toBe(true);
  });

  it('#290 arrow keys move the focus (and the tab stop) along X and Y, PageUp/PageDown along Z; Enter and Space press', async () => {
    const user = userEvent.setup();
    const { cube, calls } = await setup();
    act(() => button(cube, '+z').focus());
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(button(cube, '+x+z'));
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(button(cube, '+x+y+z'));
    expect(button(cube, '+x+y+z').tabIndex).toBe(0);
    expect(button(cube, '+z').tabIndex).toBe(-1);
    await user.keyboard('{Enter}');
    expect(calls).toEqual(['view:1,1,1']);
    await user.keyboard('{PageDown}');
    expect(document.activeElement).toBe(button(cube, '+x+y'));
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(document.activeElement).toBe(button(cube, '+x-y'));
    await user.keyboard(' ');
    expect(calls).toEqual(['view:1,1,1', 'view:1,-1,0']);
    // At the border the focus stays; the key is consumed (it must not turn the model).
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(button(cube, '+x-y'));
  });

  it('#290 an arrow key on the cube is consumed so the stage’s own arrow keys (they turn the model) do not run', async () => {
    const user = userEvent.setup();
    const { cube } = await setup();
    const stageKey = vi.fn();
    document.addEventListener('keydown', (event) => stageKey(event.defaultPrevented), { once: true });
    act(() => button(cube, '+z').focus());
    await user.keyboard('{ArrowLeft}');
    expect(stageKey).toHaveBeenCalledWith(true);
    // A modified arrow (Shift: the stage's pan) is not the cube's.
    act(() => button(cube, '+z').focus());
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(document.activeElement).toBe(button(cube, '+z'));
  });
});

describe('#290 optional orientation: Latin directions beside the axes', () => {
  const orientation: ViewOrientation = { front: '+z', up: '+y' };
  const button = (cube: HTMLElement, id: string) => cube.querySelector<HTMLButtonElement>(`button[data-view="${id}"]`)!;

  it('#290 names are Latin with the axis: "Pohled: Anterior (+Z)", an edge "Cranioanterior (+Y +Z)"', async () => {
    const { cube } = await setup(orientation);
    const name = (id: string) => button(cube, id).getAttribute('aria-label');
    // A face names the abbreviation it shows as a word of its own (WCAG 2.5.3: the visible text is part of the name).
    expect(name('+z')).toBe('Pohled: Anterior, Ant (+Z)');
    expect(name('-z')).toBe('Pohled: Posterior, Post (\u2212Z)');
    expect(name('+y')).toBe('Pohled: Cranialis, Cran (+Y)');
    expect(name('-y')).toBe('Pohled: Caudalis, Caud (\u2212Y)');
    expect(name('+x')).toBe('Pohled: Sinister, Sin (+X)');
    expect(name('-x')).toBe('Pohled: Dexter, Dex (\u2212X)');
    expect(name('+y+z')).toBe('Pohled: Cranioanterior (+Y +Z)');
    expect(name('-x-y+z')).toBe('Pohled: Caudodextroanterior (\u2212X \u2212Y +Z)');
  });

  it('#290 the face on the screen shows the abbreviation of its Latin direction instead of the axis', async () => {
    const { cube } = await setup(orientation);
    const faces = [...cube.querySelectorAll<HTMLElement>('[data-axis]')];
    expect(faces.map((f) => f.textContent)).toEqual(['Sin', 'Dex', 'Cran', 'Caud', 'Ant', 'Post']);
    expect(faces.map((f) => f.getAttribute('aria-label'))).toContain('Pohled: Anterior, Ant (+Z)');
  });

  it('#290 the arrows lead to Latin names too ("Vlevo: pohled z Dexter (−X)")', async () => {
    const { cube } = await setup(orientation);
    const arrows = [...cube.querySelectorAll<HTMLElement>('[data-arrow]')];
    expect(arrows.map((a) => a.getAttribute('aria-label'))).toEqual([
      'Nahoru: pohled z Cranialis (+Y)',
      'Vlevo: pohled z Dexter (\u2212X)',
      'Vpravo: pohled z Sinister (+X)',
      'Dolů: pohled z Caudalis (\u2212Y)',
    ]);
  });

  it('#290 the orientation follows the model: front −X, up +Z', async () => {
    const { cube } = await setup({ front: '-x', up: '+z' });
    expect(button(cube, '-x').getAttribute('aria-label')).toBe('Pohled: Anterior, Ant (\u2212X)');
    expect(button(cube, '-x+z').getAttribute('aria-label')).toBe('Pohled: Cranioanterior (\u2212X +Z)');
  });

  it('#290 an orientation naming one axis twice is ignored: the cube shows axes as without it', async () => {
    const { cube } = await setup({ front: '+z', up: '-z' });
    expect(button(cube, '+z').getAttribute('aria-label')).toBe('Pohled z +Z');
  });
});

describe('#290 stylesheet: edges and corners next to the arrows, none for touch', () => {
  it('#290 layers: the arrows above the cube (whole in every view), the corner tools above both', () => {
    expect(rule('.cubeArrow')).toContain('z-index: var(--layer-arrow)');
    expect(rule('.cube')).toContain('z-index: var(--layer-cube)');
    expect(rule('.cubeCorner')).toContain('z-index: var(--layer-tool)');
    const layers = Object.fromEntries(
      [...(rule('.viewCube') ?? '').matchAll(/--layer-(arrow|cube|tool): (\d)/g)].map((m) => [m[1], Number(m[2])]),
    );
    expect(layers['cube']).toBeLessThan(layers['arrow']!);
    expect(layers['arrow']).toBeLessThan(layers['tool']!);
  });

  it('#290 the edge and corner areas take the pointer on a mouse and none on touch (only faces there)', () => {
    const sheet = css();
    // The first `.cubeCell {` is the base rule, the one in a coarse block must come after it: same specificity, the
    // later rule wins (it did not, in the first version: touch kept the areas).
    const base = sheet.indexOf('\n.cubeCell {');
    const coarse = sheet.indexOf('@media (pointer: coarse) {\n  .cubeCell {');
    expect(base).toBeGreaterThan(0);
    expect(coarse).toBeGreaterThan(base);
    expect(rule('.cubeCell', sheet.slice(base))).toContain('pointer-events: auto');
    expect(rule('.cubeCell', sheet.slice(coarse))).toContain('pointer-events: none');
    // And no later plain `.cubeCell` rule sets it back.
    expect(sheet.slice(coarse).match(/\n\.cubeCell \{/g)).toBeNull();
  });

  it('#290 the sizes are tokens: 0.5rem areas (2rem left in the middle of a 3rem face)', () => {
    expect(rule('.stage')).toContain('--cube-edge: 0.5rem');
    expect(rule('.stage')).toContain('--cube-face: 3rem');
  });

  it('#290 the current view and the pointed one are marked on the faces and the areas', () => {
    expect(css()).toContain('.cubeFace[data-current],\n.cubeCell[data-current]');
    expect(css()).toContain('.cubeCell[data-hot]');
  });
});

describe('#300 the arrows show while a mouse is in the cube’s box, whatever the pointer hits', () => {
  const inBox = (cube: HTMLElement) => {
    const space = screen.getByTestId('view-cube').parentElement!;
    // jsdom has no layout: the box is 100 × 100 at (200, 50).
    vi.spyOn(space, 'getBoundingClientRect').mockReturnValue({
      left: 200,
      top: 50,
      right: 300,
      bottom: 150,
      width: 100,
      height: 100,
      x: 200,
      y: 50,
      toJSON: () => ({}),
    });
    return cube;
  };

  it('#300 a pointer move over the box (on the canvas, say) marks the cube; one outside clears it', async () => {
    const { cube } = await setup();
    inBox(cube);
    const at = (x: number, y: number) =>
      act(() => {
        const event = new MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true, buttons: 0 });
        Object.defineProperty(event, 'pointerType', { value: 'mouse' });
        document.dispatchEvent(event);
      });
    expect(cube.hasAttribute('data-near')).toBe(false);
    at(210, 140);
    expect(cube.hasAttribute('data-near')).toBe(true);
    at(100, 140);
    expect(cube.hasAttribute('data-near')).toBe(false);
  });

  it('#300 not for touch or pen, not while a button is held (a drag turns the model), and not when the pointer leaves', async () => {
    const { cube } = await setup();
    inBox(cube);
    const at = (x: number, y: number, type: string, buttons = 0) =>
      act(() => {
        const event = new MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true, buttons });
        Object.defineProperty(event, 'pointerType', { value: type });
        document.dispatchEvent(event);
      });
    at(210, 140, 'touch');
    expect(cube.hasAttribute('data-near')).toBe(false);
    at(210, 140, 'mouse');
    expect(cube.hasAttribute('data-near')).toBe(true);
    at(210, 140, 'mouse', 1);
    expect(cube.hasAttribute('data-near')).toBe(false);
    at(210, 140, 'mouse');
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(cube.hasAttribute('data-near')).toBe(false);
  });

  it('#300 folded, there is no box: nothing is marked', async () => {
    const user = userEvent.setup();
    const { cube } = await setup();
    await user.click(screen.getByRole('button', { name: 'Skrýt kostku pohledů' }));
    expect(cube.getAttribute('data-open')).toBe('false');
    act(() => {
      const event = new MouseEvent('pointermove', { clientX: 1, clientY: 1, bubbles: true });
      Object.defineProperty(event, 'pointerType', { value: 'mouse' });
      document.dispatchEvent(event);
    });
    expect(cube.hasAttribute('data-near')).toBe(false);
  });
});
