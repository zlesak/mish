import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createRef } from 'react';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { CameraActions } from '../../src/scene/CameraActions';
import { renderWithI18n } from '../i18n';
import { TIP_DELAY_MS } from '../../src/react/useHoverIntent';
import { CUBE_VIEWS, type ViewOrientation } from '../../src/react/cubeGeometry';
import { ViewCube, type ViewCubeHandle } from '../../src/react/ViewCube';

// #287, #302: the view cube on its own – compact, "Výchozí pohled" at the cube, folded by default at every stage width,
// no arrows around it, and only readable face labels.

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
      (preset: string | readonly number[]) =>
        void calls.push(`view:${typeof preset === 'string' ? preset : preset.join(',')}`),
    ),
  };
  return { actions: a, calls };
}

/** The cube as the viewer mounts it: folded (#302). `open` (the default here) unfolds it first, as a user does. */
async function setup(
  orientation: ViewOrientation = { front: '+z', up: '+y' },
  { open = true }: { open?: boolean } = {},
) {
  const { actions: a, calls } = actions();
  const ref = createRef<ViewCubeHandle>();
  await renderWithI18n(
    <div data-testid="stage" data-tip-bounds="">
      <ViewCube actions={a} ref={ref} orientation={orientation} />
    </div>,
  );
  const cube = await screen.findByRole('group', { name: 'Pohledy na model' });
  if (open) await userEvent.setup().click(screen.getByRole('button', { name: 'Zobrazit kostku pohledů' }));
  return { actions: a, calls, ref, cube };
}

const cameraFrom = (x: number, y: number, z: number) => {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(x, y, z);
  camera.lookAt(0, 0, 0);
  return camera.quaternion.toArray() as [number, number, number, number];
};

const css = () => readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
/** The body of the first rule with exactly this selector (plain text search). */
const rule = (selector: string, sheet = css()) => {
  const start = sheet.indexOf(`${selector} {`);
  return start < 0 ? undefined : sheet.slice(start + selector.length + 2, sheet.indexOf('}', start));
};
describe('#302 no arrows around the cube, "Výchozí pohled" at the cube', () => {
  it('#302 the cube has the 26 views, then reset and the toggle – no arrow in the DOM, none in the tab order', async () => {
    const { cube } = await setup();
    expect(cube.querySelector('[data-arrow]')).toBeNull();
    const buttons = within(cube).getAllByRole('button');
    // #290: 26 views – faces, edges, corners – then the tools (the tab order of the cube's parts).
    expect(buttons.slice(0, 26).map((b) => b.getAttribute('data-view'))).toEqual(CUBE_VIEWS.map((v) => v.id));
    expect(buttons.slice(26).map((b) => b.ariaLabel)).toEqual(['Výchozí pohled', 'Skrýt kostku pohledů']);
    expect(screen.queryByRole('button', { name: /^(Nahoru|Dolů|Vlevo|Vpravo):/ })).toBeNull();
    expect(cube.querySelector('[data-edge]')).toBeNull();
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
});

describe('#302 folded by default at every stage width, the choice remembered', () => {
  it('#302 the cube starts with only the orientation icon; a tap opens it, another folds it again', async () => {
    const user = userEvent.setup();
    const { cube } = await setup(undefined, { open: false });
    const toggle = screen.getByRole('button', { name: 'Zobrazit kostku pohledů' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(cube.getAttribute('data-open')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Zepředu (anterior), Ant' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Výchozí pohled' })).toBeNull();
    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Skrýt kostku pohledů' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Zepředu (anterior), Ant' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Skrýt kostku pohledů' }));
    expect(cube.getAttribute('data-open')).toBe('false');
  });

  it('#302 a stage of any width starts folded: the width of the stage is not looked at (no size observer, no query)', async () => {
    const observed = vi.fn();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = observed;
        unobserve() {}
        disconnect() {}
      },
    );
    try {
      const { cube } = await setup(undefined, { open: false });
      expect(cube.getAttribute('data-open')).toBe('false');
      expect(observed).not.toHaveBeenCalled();
      expect(css()).not.toContain('--cube-default');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('#302 the user’s choice stays: opened by hand, it stays open while the camera turns and the cube re-renders', async () => {
    const { cube, ref } = await setup();
    act(() => ref.current!.turn(cameraFrom(5, 0, 0)));
    act(() => ref.current!.turn(cameraFrom(0, 5, 0.05)));
    expect(cube.getAttribute('data-open')).toBe('true');
  });

  it('#287 opened again, the cube shows the camera’s current turn at once', async () => {
    const user = userEvent.setup();
    const { ref } = await setup();
    await user.click(screen.getByRole('button', { name: 'Skrýt kostku pohledů' }));
    act(() => ref.current!.turn(cameraFrom(0, 0, 5)));
    await user.click(screen.getByRole('button', { name: 'Zobrazit kostku pohledů' }));
    expect(screen.getByTestId('view-cube').style.getPropertyValue('--cube-turn')).toBe(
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
    expect(names).toEqual([
      'Zleva (sinister), Sin',
      'Zprava (dexter), Dex',
      'Shora (cranialis), Cran',
      'Zdola (caudalis), Caud',
      'Zepředu (anterior), Ant',
      'Zezadu (posterior), Post',
    ]);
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

describe('#287 stylesheet: compact, tokens only, no arrows', () => {
  it('#287 no px anywhere (rem and --mish-* tokens only)', () => {
    expect(css().replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/\dpx\b/);
  });

  it('#302 a 3rem cube in a 6rem box with the two corner tools; no arrow rule is left in the stylesheet', () => {
    expect(rule('.stage')).toContain('--cube-face: 3rem');
    expect(rule('.stage')).toContain('--cube-box: calc(var(--cube-face) + 2 * var(--cube-tool))');
    expect(rule('.stage')).toContain('--cube-block: var(--cube-box)');
    // 24 px deep (WCAG 2.5.8).
    expect(rule('.stage')).toContain('--cube-tool: 1.5rem');
    expect(rule('.cubeTool.cubeTool')).toContain('min-block-size: var(--cube-tool)');
    expect(css()).not.toMatch(/cubeArrow|data-arrow|data-near|--layer-arrow|--cube-arrow/);
  });

  it('#287, #994: folded, the toggle is an orientation icon the size of a button', () => {
    expect(rule(".viewCube[data-open='false'] .cubeToggle.cubeToggle")).toContain(
      'min-inline-size: var(--mish-size-control)',
    );
    expect(rule(".viewCube[data-open='false'] .cubeToggle.cubeToggle")).toContain(
      'min-block-size: var(--mish-size-control)',
    );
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

  it('#290 each of the 26 views has one real button, named by its sides; faces keep their names', async () => {
    const { cube } = await setup();
    const buttons = [...cube.querySelectorAll<HTMLButtonElement>('button[data-view]')];
    expect(buttons).toHaveLength(26);
    const name = (id: string) => button(cube, id).getAttribute('aria-label');
    expect(name('+z')).toBe('Zepředu (anterior), Ant');
    expect(name('+x+z')).toBe('Zleva zepředu (sinistroanterior)');
    expect(name('-x+y-z')).toBe('Shora zprava zezadu (craniodextroposterior)');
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
    const cube = screen.getByRole('group', { name: 'Pohledy na model' });
    const caption = () => cube.querySelector<HTMLElement>('[data-tooltip]')!;
    act(() => button(cube, '+x+z').focus());
    expect(caption().hidden).toBe(false);
    expect(caption().textContent).toBe('Zleva zepředu (sinistroanterior)');
    act(() => button(cube, '+x').focus());
    expect(caption().textContent).toBe('Zleva (sinister), Sin (B)');
  });
});

describe('#290 keyboard: one tab stop, arrows between the 26 views', () => {
  const button = (cube: HTMLElement, id: string) => cube.querySelector<HTMLButtonElement>(`button[data-view="${id}"]`)!;

  it('#290 only one of the 26 buttons is in the tab order (the front face first); the tools stay as before', async () => {
    const { cube } = await setup();
    const stops = [...cube.querySelectorAll<HTMLButtonElement>('button[data-view]')].filter((b) => b.tabIndex === 0);
    expect(stops.map((b) => b.getAttribute('data-view'))).toEqual(['+z']);
    expect(screen.getByRole('button', { name: 'Výchozí pohled' }).tabIndex).toBe(0);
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

  it('#290 names say the side and the Latin direction: "Zepředu (anterior)", an edge "Shora zepředu (cranioanterior)"', async () => {
    const { cube } = await setup(orientation);
    const name = (id: string) => button(cube, id).getAttribute('aria-label');
    // A face names the abbreviation it shows as a word of its own (WCAG 2.5.3: the visible text is part of the name).
    expect(name('+z')).toBe('Zepředu (anterior), Ant');
    expect(name('-z')).toBe('Zezadu (posterior), Post');
    expect(name('+y')).toBe('Shora (cranialis), Cran');
    expect(name('-y')).toBe('Zdola (caudalis), Caud');
    expect(name('+x')).toBe('Zleva (sinister), Sin');
    expect(name('-x')).toBe('Zprava (dexter), Dex');
    expect(name('+y+z')).toBe('Shora zepředu (cranioanterior)');
    expect(name('-x-y+z')).toBe('Zdola zprava zepředu (caudodextroanterior)');
  });

  it('#290 the face on the screen shows the abbreviation of its Latin direction ', async () => {
    const { cube } = await setup(orientation);
    const faces = [...cube.querySelectorAll<HTMLElement>('[data-axis]')];
    expect(faces.map((f) => f.textContent)).toEqual(['Sin', 'Dex', 'Cran', 'Caud', 'Ant', 'Post']);
    expect(faces.map((f) => f.getAttribute('aria-label'))).toContain('Zepředu (anterior), Ant');
  });

  it('#1001 without an orientation no view has a name: only the default view, which works', async () => {
    const user = userEvent.setup();
    const made = actions();
    const { container } = await renderWithI18n(<ViewCube actions={made.actions} />);
    expect(screen.getAllByRole('button').map((b) => b.ariaLabel)).toEqual(['Výchozí pohled']);
    expect(container.textContent).not.toMatch(/[+−][XYZ]|Pohled z/);
    await user.click(screen.getByRole('button', { name: 'Výchozí pohled' }));
    expect(made.calls).toEqual(['reset']);
  });

  it('#290 the orientation follows the model: front −X, up +Z', async () => {
    const { cube } = await setup({ front: '-x', up: '+z' });
    expect(button(cube, '-x').getAttribute('aria-label')).toBe('Zepředu (anterior), Ant');
    expect(button(cube, '-x+z').getAttribute('aria-label')).toBe('Shora zepředu (cranioanterior)');
  });

  it('#290 an orientation naming one axis twice is ignored: as without it, the default view only', async () => {
    await renderWithI18n(<ViewCube actions={actions().actions} orientation={{ front: '+z', up: '-z' }} />);
    expect(screen.getAllByRole('button').map((b) => b.ariaLabel)).toEqual(['Výchozí pohled']);
  });
});

describe('#290 stylesheet: edges and corners, none for touch', () => {
  it('#290 layers: the corner tools above the cube', () => {
    expect(rule('.cube')).toContain('z-index: var(--layer-cube)');
    expect(rule('.cubeCorner')).toContain('z-index: var(--layer-tool)');
    const layers = Object.fromEntries(
      [...(rule('.viewCube') ?? '').matchAll(/--layer-(cube|tool): (\d)/g)].map((m) => [m[1], Number(m[2])]),
    );
    expect(layers['cube']).toBeLessThan(layers['tool']!);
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

// #305: no CSS 3D rendering context. Every part carries the cube's turn (the custom property of the cube's element) in
// its own transform, and the faces turned away are marked on the cube – hidden by the stylesheet, not by
// `backface-visibility` – so the cube is painted by a WebKit that flattens each element's transform on its own too.
describe('#305 the cube without a 3D rendering context', () => {
  const awayOf = (cube: HTMLElement) =>
    (cube.querySelector('[data-testid="view-cube"]')!.getAttribute('data-away') ?? '').split(' ');

  it('#305 every face, edge and corner area on a face carries the turn in front of its transform and names its face', async () => {
    const { cube } = await setup();
    const parts = [...cube.querySelectorAll<HTMLElement>('[data-on]')];
    // 6 faces and the 8 areas on each of them.
    expect(parts).toHaveLength(6 + 6 * 8);
    for (const part of parts) expect(part.style.transform).toMatch(/^var\(--cube-turn\) matrix3d\(/);
    expect(new Set(parts.map((p) => p.dataset['on']))).toEqual(new Set(['+x', '-x', '+y', '-y', '+z', '-z']));
    // The cube's own element has no transform: it would be applied twice.
    expect(cube.querySelector<HTMLElement>('[data-testid="view-cube"]')!.style.transform).toBe('');
  });

  it('#305 the faces turned away are listed on the cube and follow the camera', async () => {
    const { cube, ref } = await setup();
    // The default view: +Z, −X and +Y in sight.
    expect(awayOf(cube).sort()).toEqual(['+x', '-y', '-z']);
    act(() => ref.current!.turn(cameraFrom(-5, -4, -3)));
    expect(awayOf(cube).sort()).toEqual(['+x', '+y', '+z']);
  });

  it('#305 a face turned away stays in the tab order and keeps its name (only hidden and out of the pointer’s reach)', async () => {
    const { cube, ref } = await setup();
    act(() => ref.current!.turn(cameraFrom(0, 0, 5)));
    const away = within(cube).getByRole('button', { name: 'Zezadu (posterior), Post' });
    expect(away.getAttribute('data-on')).toBe('-z');
    expect(awayOf(cube)).toContain('-z');
    expect(away.hasAttribute('disabled')).toBe(false);
    expect(away.hidden).toBe(false);
  });

  it('#305 the stylesheet: not a CSS 3D context (no preserve-3d, no backface-visibility), the away faces hidden by data-away', () => {
    const sheet = css();
    expect(sheet).not.toMatch(/^\s*(?:-webkit-)?transform-style:/m);
    expect(sheet).not.toMatch(/^\s*(?:-webkit-)?backface-visibility:/m);
    for (const face of ['+x', '-x', '+y', '-y', '+z', '-z']) {
      expect(sheet).toContain(`.cube[data-away~='${face}'] [data-on='${face}']`);
    }
    const hidden = rule(".cube[data-away~='-z'] [data-on='-z']", sheet.slice(sheet.indexOf(".cube[data-away~='+x']")));
    expect(hidden).toContain('clip-path: inset(50%)');
  });
});
