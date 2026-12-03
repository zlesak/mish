import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SceneCallbacks } from '../scene/types';
import type { ViewerSelection } from '../scene/ViewerController';
import { chooseArea } from '../test/areas';
import { renderWithI18n } from '../test/i18n';
import type { ViewerArea } from './areas';
import { ModelViewer, type ModelViewerProps } from './ModelViewer';
import { faceTransform } from './cubeGeometry';
import { TIP_DELAY_MS } from './useHoverIntent';

// #268 wiring of the control panel in the viewer: "Zaměřit oblast" reaches the scene through one adapter, the canvas
// keys O and F reach the React-level commands, fullscreen falls back where the API is missing (jsdom has none).

const scene = vi.hoisted(() => ({
  callbacks: null as null | SceneCallbacks,
  focus: [] as unknown[][],
  highlights: [] as unknown[][],
  calls: [] as string[],
}));

const cameraActions = vi.hoisted(() => {
  const op = (name: string) => () => void scene.calls.push(name);
  return {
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
    // `view:+y<+z`: a step of the view cube says which face it comes from (#280).
    view: (preset: string, from?: string) => void scene.calls.push(`view:${preset}${from ? `<${from}` : ''}`),
  };
});

vi.mock('../scene/ViewerController', () => ({
  ViewerController: class {
    constructor(callbacks: SceneCallbacks) {
      scene.callbacks = callbacks;
    }
    init() {
      return Promise.resolve();
    }
    getCameraActions() {
      return cameraActions;
    }
    private selection: ViewerSelection | null = null;
    sync(_models: unknown, selection: ViewerSelection) {
      this.selection = selection;
    }
    applyMaskToMainTexture(...args: unknown[]) {
      scene.highlights.push(args);
      return Promise.resolve();
    }
    // CAM's "Zaměřit oblast" (#273): flies to the highlight the controller was last synced with.
    focusSelectedArea() {
      const { activeModelId, highlight } = this.selection ?? {};
      if (!activeModelId || !highlight) return Promise.resolve(false);
      scene.focus.push([activeModelId, highlight.textureId, highlight.color]);
      return Promise.resolve(true);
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
  },
}));

// The cube's geometry is the real one; `faceTransform` (called for each face on every render of the cube) is counted,
// to tell a render of the cube from a turn written straight to the DOM (#280).
vi.mock('./cubeGeometry', async (original) => {
  const real = await original<typeof import('./cubeGeometry')>();
  return { ...real, faceTransform: vi.fn(real.faceTransform) };
});

beforeEach(() => {
  scene.callbacks = null;
  scene.focus = [];
  scene.highlights = [];
  scene.calls = [];
});

const press = (target: Element, key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => void target.dispatchEvent(event));
  return event;
};

const areas: ViewerArea[] = [
  { textureId: 'parts1', color: '#ff0000', label: 'Hlavice' },
  { textureId: 'parts1', color: '#00ff00', label: 'Krček' },
];

async function viewer(props: Partial<ModelViewerProps> = {}) {
  const result = await renderWithI18n(
    <ModelViewer
      models={[{ id: 'femur', url: '/api/models/femur/files/f1' }]}
      activeModelId="femur"
      activeTextureId="parts1"
      areas={areas}
      detectWebGL2={() => true}
      {...props}
    />,
  );
  await waitFor(() => expect(scene.callbacks).not.toBeNull());
  const canvas = result.container.querySelector<HTMLCanvasElement>('canvas[role="application"]')!;
  return { ...result, canvas };
}

const focusButton = () => screen.getByRole('button', { name: 'Zaměřit oblast' });
/** #280: the camera panel starts closed. */
const openCameraPanel = () => userEvent.click(screen.getByRole('button', { name: 'Zobrazit ovládání modelu' }));

/** A mouse resting on a control (the caption shows after TIP_DELAY_MS, not at once, and never for touch). */
async function enterAndRest(element: Element) {
  fireEvent.pointerEnter(element, { pointerType: 'mouse' });
  await act(() => new Promise((resolve) => setTimeout(resolve, TIP_DELAY_MS + 50)));
}

describe('#268 "Zaměřit oblast" in the viewer', () => {
  it('#268 disabled until an area is selected, then flies to that area through the controller’s focusSelectedArea', async () => {
    const user = userEvent.setup();
    await viewer();
    await openCameraPanel();
    expect(focusButton().hasAttribute('disabled')).toBe(true);

    await chooseArea(user, 'Krček');
    await waitFor(() => expect(focusButton().hasAttribute('disabled')).toBe(false));
    const highlights = scene.highlights.length;
    await user.click(focusButton());

    // CAM's focus (#273): the area's kept focus, recomputed for the current view – not a re-applied highlight.
    expect(scene.focus).toEqual([['femur', 'parts1', '#00ff00']]);
    expect(scene.highlights).toHaveLength(highlights);
  });

  it('#268 O on the canvas does the same; without a selection it does nothing and keeps the key unhandled', async () => {
    const user = userEvent.setup();
    const { canvas } = await viewer();
    const idle = new KeyboardEvent('keydown', { key: 'o', bubbles: true, cancelable: true });
    canvas.dispatchEvent(idle);
    expect(scene.focus).toEqual([]);
    expect(idle.defaultPrevented).toBe(false);

    await chooseArea(user, 'Hlavice');
    const press = new KeyboardEvent('keydown', { key: 'O', bubbles: true, cancelable: true });
    act(() => void canvas.dispatchEvent(press));
    expect(scene.focus).toEqual([['femur', 'parts1', '#ff0000']]);
    expect(press.defaultPrevented).toBe(true);
  });
});

describe('#268 fullscreen in the viewer', () => {
  it('#268 F on the canvas and the button: without the Fullscreen API the stage covers the window; Esc leaves', async () => {
    const user = userEvent.setup();
    const { canvas, container } = await viewer();
    const stage = container.querySelector('[data-tip-bounds]')!;
    expect(stage.hasAttribute('data-fullscreen')).toBe(false);

    await act(async () => {
      canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }));
    });
    await waitFor(() => expect(stage.getAttribute('data-fullscreen')).toBe('fallback'));
    expect(screen.getByRole('button', { name: 'Ukončit celou obrazovku' })).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(stage.hasAttribute('data-fullscreen')).toBe(false));

    await user.click(screen.getByRole('button', { name: 'Celá obrazovka' }));
    await waitFor(() => expect(stage.getAttribute('data-fullscreen')).toBe('fallback'));
    await user.click(screen.getByRole('button', { name: 'Ukončit celou obrazovku' }));
    await waitFor(() => expect(stage.hasAttribute('data-fullscreen')).toBe(false));
  });
});

describe('#268 the canvas announces every shortcut', () => {
  it('#268 aria-keyshortcuts and the hint name the pan, view, area and fullscreen keys', async () => {
    const { canvas } = await viewer();
    const keys = canvas.getAttribute('aria-keyshortcuts')?.split(' ') ?? [];
    for (const key of ['ArrowUp', 'Shift+ArrowLeft', 'Plus', 'Minus', 'R', 'P', 'B', 'H', 'Z', 'O', 'F']) {
      expect(keys).toContain(key);
    }
    const hint = document.getElementById(canvas.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toContain('Shift + šipky');
    expect(hint.textContent).toContain('O zaměří vybranou oblast');
  });
});

describe('#268 shortcuts anywhere in the stage (DEVCR m1, m2)', () => {
  it('#268 with focus on a panel button the advertised keys work (camera, views, fullscreen)', async () => {
    const { container } = await viewer();
    const stage = container.querySelector('[data-tip-bounds]')!;
    await openCameraPanel();
    const button = await screen.findByRole('button', { name: 'Přiblížit' });
    button.focus();
    // Each handled key is consumed: an arrow on a focused button must not also scroll the page (DEVCR R2 m1a).
    const handled = [
      press(button, '+'),
      press(button, 'ArrowLeft', { shiftKey: true }),
      press(button, 'r'),
      press(button, 'h'),
    ];
    expect(scene.calls).toEqual(['zoomIn', 'panLeft', 'reset', 'view:+y']);
    expect(handled.map((event) => event.defaultPrevented)).toEqual([true, true, true, true]);
    // A key that is not a shortcut (Tab) is left to the browser: no focus trap.
    expect(press(button, 'Tab').defaultPrevented).toBe(false);
    press(button, 'f');
    await waitFor(() => expect(stage.getAttribute('data-fullscreen')).toBe('fallback'));
  });

  it('#268 never from text fields, sliders, selects or editable content (they keep their own keys)', async () => {
    const user = userEvent.setup();
    const { container } = await viewer();
    await user.click(screen.getByRole('button', { name: 'Zobrazit vzhled' }));
    const slider = screen.getByLabelText('Průhlednost zvýraznění');
    const select = screen.getByLabelText('Pozadí');
    const arrow = press(slider, 'ArrowLeft');
    press(select, 'r');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    container.querySelector('[data-tip-bounds]')!.append(editable);
    press(editable, 'p');
    expect(scene.calls).toEqual([]);
    expect(arrow.defaultPrevented).toBe(false);
  });

  it('#268 a key the scene already handled on the canvas is not run a second time', async () => {
    const { canvas } = await viewer();
    canvas.addEventListener('keydown', (event) => event.preventDefault());
    press(canvas, '+');
    expect(scene.calls).toEqual([]);
  });

  it('#268 holding F toggles fullscreen once, not on every autorepeat', async () => {
    const { canvas, container } = await viewer();
    const stage = container.querySelector('[data-tip-bounds]')!;
    press(canvas, 'f');
    await waitFor(() => expect(stage.getAttribute('data-fullscreen')).toBe('fallback'));
    press(canvas, 'f', { repeat: true });
    press(canvas, 'f', { repeat: true });
    await act(async () => undefined);
    expect(stage.getAttribute('data-fullscreen')).toBe('fallback');
  });
});

describe('#268 fullscreen keeps the viewer’s own messages reachable (DEVCR R2 m2)', () => {
  const failScene = () => {
    const callbacks = scene.callbacks as unknown as {
      onError: (error: unknown, context: { modelId?: string }) => void;
    };
    act(() => callbacks.onError(new Error('boom'), {}));
  };
  const reachable = (stage: Element, element: Element | null | undefined) =>
    !!element && stage.contains(element) && element.closest('[inert]') === null;

  it('#268 the status regions live in the stage, so the fallback’s inert page never silences them', async () => {
    const user = userEvent.setup();
    const { canvas, container } = await viewer();
    const stage = container.querySelector('[data-tip-bounds]')!;
    await chooseArea(user, 'Krček');
    press(canvas, 'f');
    await waitFor(() => expect(stage.getAttribute('data-fullscreen')).toBe('fallback'));
    expect(reachable(stage, screen.getByTestId('progress-status'))).toBe(true);
    expect(reachable(stage, screen.getByTestId('availability-status'))).toBe(true);
    // The selected area (picked on the canvas in fullscreen) is still announced from inside the stage.
    const statuses = [...stage.querySelectorAll('[role="status"]')];
    expect(statuses.some((el) => reachable(stage, el) && el.textContent === 'Vybraná oblast: Krček')).toBe(true);
  });

  it('#268 an error in fullscreen shows its notice and Retry in the fullscreen element, over the stage', async () => {
    const { canvas, container } = await viewer();
    const stage = container.querySelector('[data-tip-bounds]')!;
    const root = container.querySelector('[data-fullscreen-root]')!;
    press(canvas, 'f');
    await waitFor(() => expect(root.getAttribute('data-fullscreen')).toBe('fallback'));
    expect(stage.getAttribute('data-fullscreen')).toBe('fallback');
    failScene();
    const retry = await screen.findByRole('button', { name: 'Zkusit znovu' });
    expect(reachable(root, retry)).toBe(true);
    expect(reachable(root, screen.getByText('Model se nepodařilo zobrazit'))).toBe(true);
    // Not part of the stage: the stage's shortcut keys never reach the notice's buttons.
    expect(stage.contains(retry)).toBe(false);
  });

  it('#268 DEVCR R3: the notice is one element across fullscreen toggles (no re-announced alert, focus on Retry kept)', async () => {
    const { canvas, container } = await viewer();
    const root = container.querySelector('[data-fullscreen-root]')!;
    failScene();
    const retry = await screen.findByRole('button', { name: 'Zkusit znovu' });
    const notice = screen.getByText('Model se nepodařilo zobrazit');

    press(canvas, 'f');
    await waitFor(() => expect(root.getAttribute('data-fullscreen')).toBe('fallback'));
    expect(screen.getByRole('button', { name: 'Zkusit znovu' })).toBe(retry);
    expect(screen.getByText('Model se nepodařilo zobrazit')).toBe(notice);

    act(() => retry.focus());
    press(retry, 'Escape');
    await waitFor(() => expect(root.hasAttribute('data-fullscreen')).toBe(false));
    expect(screen.getByRole('button', { name: 'Zkusit znovu' })).toBe(retry);
    expect(document.activeElement).toBe(retry);
  });

  it('#268 DEVCR R3: in native fullscreen the page is not inert, so the selection is announced once (below the stage)', async () => {
    const request = vi.fn(function (this: HTMLElement) {
      return Promise.resolve();
    });
    Object.assign(HTMLElement.prototype, { requestFullscreen: request });
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
    try {
      const user = userEvent.setup();
      const { canvas, container } = await viewer();
      const root = container.querySelector('[data-fullscreen-root]')!;
      await chooseArea(user, 'Krček');
      press(canvas, 'f');
      await waitFor(() => expect(root.getAttribute('data-fullscreen')).toBe('native'));
      const announcing = [...container.querySelectorAll('[role="status"]')].filter(
        (el) => el.textContent === 'Vybraná oblast: Krček',
      );
      expect(announcing).toHaveLength(1);
      expect(root.contains(announcing[0]!)).toBe(false);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).requestFullscreen;
      Reflect.deleteProperty(document, 'fullscreenEnabled');
    }
  });
});

// VUI: the comboboxes, the appearance and the view cube live in the stage over the model, so fullscreen keeps them.
describe('VUI overlay controls in the scene', () => {
  const textures = [
    { id: null, label: 'Povrch' },
    { id: 'parts1', label: 'Části' },
    { id: 'parts2', label: 'Svaly' },
  ];
  const textureCombobox = () => screen.queryByRole('combobox', { name: 'Textura modelu' });
  const areaCombobox = () => screen.getByRole('combobox', { name: 'Oblasti modelu' });

  it('VUI the texture combobox shows the textures, reports a choice and has no clear button', async () => {
    const user = userEvent.setup();
    const onTextureChange = vi.fn();
    await viewer({ textures, activeTextureId: 'parts1', onTextureChange });
    const box = textureCombobox()!;
    expect(box).toHaveProperty('value', 'Části');
    await user.click(box);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Povrch', 'Části', 'Svaly']);
    expect(screen.getByRole('option', { name: 'Části' }).getAttribute('aria-selected')).toBe('true');
    await user.click(screen.getByRole('option', { name: 'Povrch' }));
    expect(onTextureChange).toHaveBeenCalledWith(null);
    // Search and keyboard work as in the area combobox.
    await user.clear(box);
    await user.type(box, 'svl');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    await user.clear(box);
    await user.type(box, 'sva');
    await user.keyboard('{Enter}');
    expect(onTextureChange).toHaveBeenLastCalledWith('parts2');
    expect(screen.queryByRole('button', { name: /Zrušit výběr/ })).toBeNull();
  });

  it('VUI no texture combobox with one texture, or for a host without a texture switch (chapter, quiz)', async () => {
    // The one texture has areas: the area combobox is there, the texture combobox is not.
    const first = await viewer({
      textures: [{ id: 'parts1', label: 'Části' }],
      activeTextureId: 'parts1',
      onTextureChange: vi.fn(),
    });
    expect(areaCombobox()).toBeTruthy();
    expect(textureCombobox()).toBeNull();
    first.unmount();
    await viewer({ textures });
    expect(textureCombobox()).toBeNull();
  });

  it('VUI texture, then area combobox, in the stage (top left rail) – so they are there in fullscreen', async () => {
    const { container, canvas } = await viewer({ textures, onTextureChange: vi.fn() });
    const stage = container.querySelector('[data-tip-bounds]')!;
    const pickers = screen.getByTestId('scene-pickers');
    expect(stage.contains(pickers)).toBe(true);
    const boxes = [...pickers.querySelectorAll('[role="combobox"]')];
    expect(boxes).toEqual([textureCombobox(), areaCombobox()]);
    // Not part of the camera panel.
    expect(screen.getByRole('group', { name: 'Ovládání modelu' }).contains(pickers)).toBe(false);
    press(canvas, 'f');
    const root = container.querySelector('[data-fullscreen-root]')!;
    await waitFor(() => expect(root.getAttribute('data-fullscreen')).toBe('fallback'));
    expect(areaCombobox().closest('[inert]')).toBeNull();
  });

  it('VUI the quiz (areaList hidden) gets no combobox and no empty rail plate; its selection still works', async () => {
    await viewer({
      areaList: 'hidden',
      areaLabels: 'letters',
      areas: areas.map((area, i) => ({ ...area, letter: 'AB'[i] })),
    });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByTestId('scene-pickers')).toBeNull();
  });

  it('VUI the open list is no taller than the room below the combobox in the stage (it clips)', async () => {
    const user = userEvent.setup();
    const { container } = await viewer();
    const stage = container.querySelector<HTMLElement>('[data-tip-bounds]')!;
    const combo = areaCombobox().parentElement!;
    const rect = (top: number, bottom: number) =>
      ({
        top,
        bottom,
        left: 0,
        right: 300,
        width: 300,
        height: bottom - top,
        x: 0,
        y: top,
        toJSON: () => null,
      }) as DOMRect;
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(rect(0, 400));
    vi.spyOn(combo, 'getBoundingClientRect').mockReturnValue(rect(50, 94));
    await user.click(areaCombobox());
    const list = document.getElementById(areaCombobox().getAttribute('aria-controls')!)!;
    expect(list.style.getPropertyValue('--combo-room')).toBe(`${400 - 94 - 8}px`);
    await user.keyboard('{Escape}');
    // A very short stage: never below three options' worth.
    vi.spyOn(combo, 'getBoundingClientRect').mockReturnValue(rect(300, 344));
    await user.click(areaCombobox());
    expect(list.style.getPropertyValue('--combo-room')).toBe('128px');
  });

  it('VUI the stylesheet caps the list by the measured room; the stage is one column as wide as itself', () => {
    const css = readFileSync(path.join(import.meta.dirname, 'ModelViewer.module.css'), 'utf8');
    // The canvas's buffer width must not widen the column past the stage after a viewport shrink (overlays pushed out).
    expect(/\.stage \{([^}]*)\}/.exec(css)?.[1]).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(/\.comboList \{([^}]*)\}/.exec(css)?.[1]).toContain('max-block-size: min(16rem, var(--combo-room, 16rem))');
  });

  it('VUI "Vzhled" is its own folded panel in the stage, not in the camera panel, below the comboboxes', async () => {
    const user = userEvent.setup();
    const { container } = await viewer();
    const stage = container.querySelector('[data-tip-bounds]')!;
    const toggle = screen.getByRole('button', { name: 'Zobrazit vzhled' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(stage.contains(toggle)).toBe(true);
    expect(screen.getByRole('group', { name: 'Ovládání modelu' }).contains(toggle)).toBe(false);
    // One column with the comboboxes, after them: it can never cover them.
    const pickers = screen.getByTestId('scene-pickers');
    expect(pickers.parentElement).toBe(toggle.closest('[data-open]')!.parentElement);
    expect(pickers.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(toggle);
    fireEvent.change(screen.getByLabelText('Průhlednost zvýraznění'), { target: { value: '30' } });
    expect(screen.getByRole('button', { name: 'Skrýt vzhled' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('VUI the view cube: six faces named by axis fly the camera to look from that side', async () => {
    const user = userEvent.setup();
    const { container } = await viewer();
    const cube = screen.getByRole('group', { name: 'Pohledy z os X, Y a Z' });
    expect(container.querySelector('[data-tip-bounds]')!.contains(cube)).toBe(true);
    const faces = [...cube.querySelectorAll<HTMLElement>('[data-axis]')];
    expect(faces.every((face) => face.tagName === 'BUTTON')).toBe(true);
    expect(faces.map((f) => f.getAttribute('aria-label'))).toEqual([
      'Pohled z +X',
      'Pohled z −X',
      'Pohled z +Y',
      'Pohled z −Y',
      'Pohled z +Z',
      'Pohled z −Z',
    ]);
    expect(faces.map((f) => f.textContent)).toEqual(['+X', '−X', '+Y', '−Y', '+Z', '−Z']);
    expect(faces.map((f) => f.getAttribute('aria-keyshortcuts'))).toEqual(['B', 'Shift+B', 'H', 'Shift+H', 'P', 'Z']);
    for (const face of faces) await user.click(face);
    expect(scene.calls).toEqual(['view:+x', 'view:-x', 'view:+y', 'view:-y', 'view:+z', 'view:-z']);
  });

  it('VUI the cube turns with the camera the scene reports, without a React render per frame', async () => {
    await viewer();
    const cube = screen.getByTestId('view-cube');
    const initial = cube.style.transform;
    expect(initial).toMatch(/^matrix3d\(/);
    const front = new THREE.PerspectiveCamera();
    front.position.set(0, 0, 5);
    front.lookAt(0, 0, 0);
    act(() => scene.callbacks!.onCameraTurn!(front.quaternion.toArray() as [number, number, number, number]));
    expect(cube.style.transform).toBe('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)');
    expect(initial).not.toBe(cube.style.transform);
  });

  it('VUI a focused or pointed face shows a caption with its name and key; Escape hides it (WCAG 1.4.13)', async () => {
    await viewer();
    const face = screen.getByRole('button', { name: 'Pohled z −Y' });
    const caption = screen
      .getByRole('group', { name: 'Pohledy z os X, Y a Z' })
      .querySelector<HTMLElement>('[data-tooltip]')!;
    expect(caption.hidden).toBe(true);
    expect(caption.getAttribute('aria-hidden')).toBe('true');
    act(() => face.focus());
    expect(caption.hidden).toBe(false);
    expect(caption.textContent).toBe('Pohled z −Y (Shift + H)');
    const escape = press(face, 'Escape');
    expect(caption.hidden).toBe(true);
    expect(escape.defaultPrevented).toBe(true);
    act(() => face.blur());
    await enterAndRest(screen.getByRole('button', { name: 'Pohled z +Z' }));
    expect(caption.textContent).toBe('Pohled z +Z (P)');
  });

  it('VUI focus never scrolls the clipping stage (a face turned away reaches past its edge)', async () => {
    const { container } = await viewer();
    const stage = container.querySelector<HTMLElement>('[data-tip-bounds]')!;
    stage.scrollLeft = 18;
    stage.scrollTop = 5;
    fireEvent.scroll(stage);
    expect([stage.scrollLeft, stage.scrollTop]).toEqual([0, 0]);
  });

  it('VUI R2 (DEVCR M3): without WebGL the texture combobox comes before the areas and reports a choice', async () => {
    const user = userEvent.setup();
    const onTextureChange = vi.fn();
    const { container } = await renderWithI18n(
      <ModelViewer
        models={[{ id: 'femur', url: '/api/models/femur/files/f1' }]}
        activeModelId="femur"
        activeTextureId="parts1"
        areas={areas}
        detectWebGL2={() => false}
        textures={textures}
        onTextureChange={onTextureChange}
      />,
    );
    expect(container.querySelector('[data-viewer-state="fallback"]')).not.toBeNull();
    const boxes = screen.getAllByRole('combobox');
    expect(boxes).toEqual([textureCombobox(), areaCombobox()]);
    await user.click(textureCombobox()!);
    await user.click(screen.getByRole('option', { name: 'Svaly' }));
    expect(onTextureChange).toHaveBeenCalledWith('parts2');
  });

  it('VUI R2 (DEVCR m5): typing into a closed combobox measures the room too (a keyboard user never clicks)', async () => {
    const user = userEvent.setup();
    const { container } = await viewer();
    const stage = container.querySelector<HTMLElement>('[data-tip-bounds]')!;
    const combo = areaCombobox().parentElement!;
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 400));
    vi.spyOn(combo, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 50, 300, 44));
    act(() => areaCombobox().focus());
    await user.keyboard('k');
    const list = document.getElementById(areaCombobox().getAttribute('aria-controls')!)!;
    expect(list.hidden).toBe(false);
    expect(list.style.getPropertyValue('--combo-room')).toBe(`${400 - 94 - 8}px`);
  });

  it('VUI R2 (DEVCR m5): an Escape an inner control already took leaves the cube caption shown', async () => {
    await viewer();
    const face = screen.getByRole('button', { name: 'Pohled z +Z' });
    const caption = screen
      .getByRole('group', { name: 'Pohledy z os X, Y a Z' })
      .querySelector<HTMLElement>('[data-tooltip]')!;
    await enterAndRest(face);
    expect(caption.hidden).toBe(false);
    // A combobox (React) consumed this Escape: it closed its list, the caption stays.
    const taken = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    taken.preventDefault();
    act(() => void areaCombobox().dispatchEvent(taken));
    expect(caption.hidden).toBe(false);
  });

  describe('VUI R2 (DEVCR M1): the rail ends above the camera panel where they would overlap', () => {
    const observers: Array<{ callback: () => void; targets: Element[] }> = [];
    const Original = globalThis.ResizeObserver;
    beforeEach(() => {
      observers.length = 0;
      globalThis.ResizeObserver = class {
        targets: Element[] = [];
        constructor(public callback: () => void) {
          observers.push(this);
        }
        observe(target: Element) {
          this.targets.push(target);
        }
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    });
    afterEach(() => {
      globalThis.ResizeObserver = Original;
    });

    it('VUI R3 (DEVCR n3): the observer is disconnected when the viewer goes away', async () => {
      const disconnect = vi.spyOn(globalThis.ResizeObserver.prototype, 'disconnect');
      const { unmount } = await viewer();
      const before = disconnect.mock.calls.length;
      unmount();
      expect(disconnect.mock.calls.length).toBeGreaterThan(before);
    });

    it('VUI R2 measured from the panel’s top on each resize of the stage or panel; removed when clear', async () => {
      const { container } = await viewer();
      const stage = container.querySelector<HTMLElement>('[data-tip-bounds]')!;
      const rail = screen.getByTestId('scene-pickers').parentElement!;
      const panel = screen.getByRole('group', { name: 'Ovládání modelu' });
      const watched = observers.flatMap((o) => o.targets);
      expect(watched).toEqual(expect.arrayContaining([stage, panel]));
      const resize = () => act(() => observers.forEach((o) => o.callback()));
      // 640 px stage (1280 px at 200 %): the rail (8..296) reaches over the open panel (269..632, from y 322).
      vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 8, 288, 464));
      const panelBox = vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(269, 322, 363, 150));
      resize();
      expect(rail.style.getPropertyValue('--rail-room')).toBe(`${322 - 8 - 8}px`);
      // Folded, the panel is a narrow bar at the right: the rail takes the stage's height again.
      panelBox.mockReturnValue(new DOMRect(560, 370, 72, 102));
      resize();
      expect(rail.style.getPropertyValue('--rail-room')).toBe('');
      // Narrow layout: the rail is `display: contents` (no box), the panel is below the model – nothing to cap.
      panelBox.mockReturnValue(new DOMRect(0, 322, 320, 150));
      vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 0, 0));
      resize();
      expect(rail.style.getPropertyValue('--rail-room')).toBe('');
    });
  });

  it('VUI R2 the stylesheet: the rail is capped by the measured room and painted above the camera panel', () => {
    const css = readFileSync(path.join(import.meta.dirname, 'ModelViewer.module.css'), 'utf8');
    // The body of the first rule with exactly this selector – a plain text search, no pattern built from the selector.
    const rule = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      return start < 0 ? undefined : css.slice(start + selector.length + 2, css.indexOf('}', start));
    };
    expect(rule('.rail')).toContain('max-block-size: var(--rail-room, none)');
    expect(rule('.rail')).toContain('z-index: var(--rail-layer)');
    expect(rule('.stage')).toContain('--rail-layer: 1');
    // Its own stacking context: the rail stays below the fullscreen notices, which lie over the stage.
    expect(rule('.stage')).toContain('isolation: isolate');
    // Narrow: the open panel takes the stage width (320 px, DEVCR M2), above the bar below the model.
    expect(rule(".appearanceDock[data-open='true']")).toContain('place-self: stretch');
  });

  it('VUI Shift + B and Shift + H show −X and −Y from anywhere in the stage; the hint names them', async () => {
    const { canvas } = await viewer();
    press(canvas, 'B', { shiftKey: true });
    press(canvas, 'H', { shiftKey: true });
    expect(scene.calls).toEqual(['view:-x', 'view:-y']);
    const keys = canvas.getAttribute('aria-keyshortcuts')?.split(' ') ?? [];
    expect(keys).toEqual(expect.arrayContaining(['Shift+B', 'Shift+H']));
    const hint = document.getElementById(canvas.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toContain('Shift + B a Shift + H z osy −X a −Y');
  });
});

// #280: looking straight at a face (say +X) the other faces are hidden behind it. Arrows around the cube and the edges
// of the face in front go to the neighbouring faces, named by where they lead.
describe('#280 view cube: arrows and edges to the neighbouring faces', () => {
  const cameraFrom = (x: number, y: number, z: number) => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(x, y, z);
    camera.lookAt(0, 0, 0);
    return camera.quaternion.toArray() as [number, number, number, number];
  };
  const turnTo = (x: number, y: number, z: number) => act(() => scene.callbacks!.onCameraTurn!(cameraFrom(x, y, z)));
  const cube = () => screen.getByRole('group', { name: 'Pohledy z os X, Y a Z' });
  const names = (selector: string) =>
    [...cube().querySelectorAll<HTMLElement>(selector)].map((b) => b.getAttribute('aria-label'));
  const caption = () => cube().querySelector<HTMLElement>('[data-tooltip]')!;
  // The cube steps from where the last press is flying to, for as long as a flight takes: `later` is past that.
  let clock = 0;
  const later = () => void (clock += 2000);
  beforeEach(() => {
    clock = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
  });
  afterEach(() => vi.mocked(performance.now).mockRestore());

  it('#280 four arrow buttons after the faces, named by the view they lead to from the nearest face', async () => {
    const user = userEvent.setup();
    await viewer();
    // The default 3/4 view is nearest to +Z.
    expect(names('[data-arrow]')).toEqual([
      'Nahoru: pohled z +Y',
      'Vlevo: pohled z −X',
      'Vpravo: pohled z +X',
      'Dolů: pohled z −Y',
    ]);
    const buttons = within(cube()).getAllByRole('button');
    expect(buttons.slice(0, 6).every((b) => b.hasAttribute('data-axis'))).toBe(true);
    expect(buttons.slice(6, 10).map((b) => b.getAttribute('data-arrow'))).toEqual(['up', 'left', 'right', 'down']);
    for (const arrow of buttons.slice(6, 10)) {
      expect(arrow.tagName).toBe('BUTTON');
      expect(arrow.tabIndex).toBe(0);
      expect(arrow.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
      await user.click(arrow);
      later();
    }
    expect(scene.calls).toEqual(['view:+y<+z', 'view:-x<+z', 'view:+x<+z', 'view:-y<+z']);
  });

  it('#280 the arrows follow the camera: from +X the neighbours are ±Z and ±Y, from above ±X and ±Z', async () => {
    const user = userEvent.setup();
    await viewer();
    turnTo(5, 0, 0);
    expect(names('[data-arrow]')).toEqual([
      'Nahoru: pohled z +Y',
      'Vlevo: pohled z +Z',
      'Vpravo: pohled z −Z',
      'Dolů: pohled z −Y',
    ]);
    await user.click(screen.getByRole('button', { name: 'Vpravo: pohled z −Z' }));
    later();
    // From above (+Y, the +z side at the top of the screen).
    turnTo(0, 5, -0.05);
    expect(names('[data-arrow]')).toEqual([
      'Nahoru: pohled z +Z',
      'Vlevo: pohled z +X',
      'Vpravo: pohled z −X',
      'Dolů: pohled z −Z',
    ]);
    await user.click(screen.getByRole('button', { name: 'Dolů: pohled z −Z' }));
    expect(scene.calls).toEqual(['view:-z<+x', 'view:-z<+y']);
  });

  it('#280 face-on, the four edges of the face in front are buttons to the neighbours; an oblique view has none', async () => {
    const user = userEvent.setup();
    const { canvas } = await viewer();
    // Oblique (default): the neighbouring faces are visible themselves.
    expect(names('[data-edge]')).toEqual([]);
    turnTo(5, 0, 0);
    expect(names('[data-edge]')).toEqual([
      'Horní hrana: pohled z +Y',
      'Levá hrana: pohled z +Z',
      'Pravá hrana: pohled z −Z',
      'Dolní hrana: pohled z −Y',
    ]);
    const edges = [...cube().querySelectorAll<HTMLButtonElement>('[data-edge]')];
    expect(edges.every((edge) => edge.tagName === 'BUTTON' && edge.type === 'button')).toBe(true);
    // Pointer targets only: the arrows are the same commands for the keyboard, so Tab does not stop twice.
    expect(edges.map((edge) => edge.tabIndex)).toEqual([-1, -1, -1, -1]);
    // …and not for a screen reader either (DEVCR m3): they come and go with the camera and repeat the arrows.
    expect(edges.map((edge) => edge.getAttribute('aria-hidden'))).toEqual(['true', 'true', 'true', 'true']);
    expect(within(cube()).getAllByRole('button')).toHaveLength(11); // + the cube's own toggle
    // A press leaves the focus where it was (the canvas keeps its keys).
    act(() => canvas.focus());
    for (const edge of edges) {
      await user.click(edge);
      later();
    }
    expect(scene.calls).toEqual(['view:+y<+x', 'view:+z<+x', 'view:-z<+x', 'view:-y<+x']);
    expect(document.activeElement).toBe(canvas);
    // Turned away again, the edges are gone.
    turnTo(-1.8, 0.8, 2.9);
    expect(names('[data-edge]')).toEqual([]);
  });

  it('#280 an edge that holds the focus hands it to its arrow before it goes away (focus is never dropped to the page)', async () => {
    await viewer();
    turnTo(0, 0, 5);
    const edge = cube().querySelector<HTMLButtonElement>('[data-edge="left"]')!;
    act(() => edge.focus());
    expect(document.activeElement).toBe(edge);
    fireEvent.click(edge);
    expect(scene.calls).toEqual(['view:-x<+z']);
    expect(document.activeElement).toBe(cube().querySelector('[data-arrow="left"]'));
    // The flight leaves the face-on view: the edge unmounts, the focus is still in the cube.
    turnTo(-3, 0, 4);
    expect(cube().querySelector('[data-edge]')).toBeNull();
    expect(cube().contains(document.activeElement)).toBe(true);
  });

  it('#280 the caption names a focused arrow and a pointed edge like the buttons do; Escape hides it', async () => {
    await viewer();
    const arrow = screen.getByRole('button', { name: 'Vlevo: pohled z −X' });
    expect(caption().hidden).toBe(true);
    act(() => arrow.focus());
    expect(caption().hidden).toBe(false);
    expect(caption().textContent).toBe('Vlevo: pohled z −X');
    expect(press(arrow, 'Escape').defaultPrevented).toBe(true);
    expect(caption().hidden).toBe(true);
    act(() => arrow.blur());
    turnTo(0, 0, 5);
    await enterAndRest(cube().querySelector('[data-edge="up"]')!);
    expect(caption().textContent).toBe('Horní hrana: pohled z +Y');
    // The caption follows the camera too: the same arrow now leads elsewhere.
    fireEvent.pointerLeave(cube().querySelector('[data-edge="up"]')!);
    act(() => arrow.focus());
    turnTo(5, 0, 0);
    expect(caption().textContent).toBe('Vlevo: pohled z +Z');
  });

  it('#280 over the top and back (DEVCR M1): up from +Z arrives with +Z below, so down returns and up goes on to −Z', async () => {
    const user = userEvent.setup();
    await viewer();
    turnTo(0, 0, 5);
    await user.click(screen.getByRole('button', { name: 'Nahoru: pohled z +Y' }));
    expect(scene.calls).toEqual(['view:+y<+z']);
    // Where the scene arrives for that step: above, a hair towards +Z.
    turnTo(0, 5, 0.05);
    later();
    expect(names('[data-arrow]')).toEqual([
      'Nahoru: pohled z −Z',
      'Vlevo: pohled z −X',
      'Vpravo: pohled z +X',
      'Dolů: pohled z +Z',
    ]);
    await user.click(screen.getByRole('button', { name: 'Dolů: pohled z +Z' }));
    expect(scene.calls).toEqual(['view:+y<+z', 'view:+z<+y']);
  });

  it('#280 a press during a flight steps from where the flight is going, not from the face nearest at that moment', async () => {
    const user = userEvent.setup();
    await viewer();
    turnTo(0, 0, 5);
    const right = () => cube().querySelector<HTMLElement>('[data-arrow="right"]')!;
    // Two quick presses: two steps (+Z → +X → −Z), though +Z is still in front.
    await user.click(right());
    // The names say where the next press goes (DEVCR n1): from +X at once, though +Z is still in front.
    expect(names('[data-arrow]')).toEqual([
      'Nahoru: pohled z +Y',
      'Vlevo: pohled z +Z',
      'Vpravo: pohled z −Z',
      'Dolů: pohled z −Y',
    ]);
    act(() => right().focus());
    expect(caption().textContent).toBe('Vpravo: pohled z −Z');
    // …and keep saying it while the flight is on its way.
    turnTo(1, 0, 5);
    expect(names('[data-arrow]')[2]).toBe('Vpravo: pohled z −Z');
    await user.click(right());
    expect(scene.calls).toEqual(['view:+x<+z', 'view:-z<+x']);
    // Also part-way there, and up from there goes over the top from −Z.
    turnTo(4, 0, 3);
    turnTo(4, 0, -3);
    await user.click(cube().querySelector<HTMLElement>('[data-arrow="up"]')!);
    expect(scene.calls.at(-1)).toBe('view:+y<-z');
    // A face pressed is a destination too.
    await user.click(screen.getByRole('button', { name: 'Pohled z +X' }));
    await user.click(right());
    expect(scene.calls.slice(-2)).toEqual(['view:+x', 'view:-z<+x']);
  });

  it('#280 the destination is forgotten once the flight is over or the user turns the model away from it', async () => {
    const user = userEvent.setup();
    await viewer();
    turnTo(0, 0, 5);
    const right = () => cube().querySelector<HTMLElement>('[data-arrow="right"]')!;
    // The flight was stopped (a press on the canvas) and never arrived: later, the step is from what is on screen.
    await user.click(right());
    later();
    await user.click(right());
    expect(scene.calls).toEqual(['view:+x<+z', 'view:+x<+z']);
    // The user drags the other way during the flight: away from the destination, so it no longer counts.
    turnTo(1, 0, 5);
    turnTo(-2, 0, 5);
    await user.click(right());
    expect(scene.calls.at(-1)).toBe('view:+x<+z');
  });

  it('#280 an edge that went away under the pointer has no caption when the next face-on view comes (DEVCR m2)', async () => {
    await viewer();
    turnTo(0, 0, 5);
    await enterAndRest(cube().querySelector('[data-edge="up"]')!);
    expect(caption().hidden).toBe(false);
    // The flight leaves the face: the edge unmounts without a pointerleave.
    turnTo(-3, 0, 4);
    expect(caption().hidden).toBe(true);
    turnTo(-5, 0, 0);
    expect(cube().querySelectorAll('[data-edge]')).toHaveLength(4);
    expect(caption().hidden).toBe(true);
    expect(caption().textContent).toBe('');
  });

  it('#280 a flight that never arrived: when its time is over the names are those of what is on screen again', async () => {
    await viewer();
    turnTo(0, 0, 5);
    vi.useFakeTimers();
    try {
      fireEvent.click(cube().querySelector('[data-arrow="right"]')!);
      expect(names('[data-arrow]')[2]).toBe('Vpravo: pohled z −Z');
      later();
      act(() => void vi.advanceTimersByTime(1500));
      expect(names('[data-arrow]')[2]).toBe('Vpravo: pohled z +X');
    } finally {
      vi.useRealTimers();
    }
  });

  it('#280 a focused edge that went away is forgotten too: no caption at the next face-on view', async () => {
    await viewer();
    turnTo(0, 0, 5);
    act(() => cube().querySelector<HTMLButtonElement>('[data-edge="left"]')!.focus());
    expect(caption().textContent).toBe('Levá hrana: pohled z −X');
    turnTo(-3, 0, 4);
    turnTo(-5, 0, 0);
    expect(cube().querySelectorAll('[data-edge]')).toHaveLength(4);
    expect(caption().hidden).toBe(true);
  });

  it('#280 a turn within the same view is written to the DOM only; React renders the cube when its neighbours change', async () => {
    await viewer();
    const renders = () => vi.mocked(faceTransform).mock.calls.length / 6;
    const transform = () => screen.getByTestId('view-cube').style.transform;
    const before = { renders: renders(), transform: transform() };
    // Still nearest to +Z and oblique: 20 frames of a drag.
    for (let i = 1; i <= 20; i++) turnTo(-1.8 + i * 0.05, 0.8, 2.9);
    expect(transform()).not.toBe(before.transform);
    expect(renders()).toBe(before.renders);
    expect(names('[data-arrow]')[1]).toBe('Vlevo: pohled z −X');
    // Another face in front: one render, with the new names.
    turnTo(5, 0.5, 1);
    expect(renders()).toBe(before.renders + 1);
    expect(names('[data-arrow]')[1]).toBe('Vlevo: pohled z +Z');
  });

  it('#280 stylesheet: arrows and edges are at least 24 px deep, the cube block keeps clear of the rail and the panel', () => {
    const css = readFileSync(path.join(import.meta.dirname, 'ModelViewer.module.css'), 'utf8');
    const rule = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      return start < 0 ? undefined : css.slice(start + selector.length + 2, css.indexOf('}', start));
    };
    // 1.5rem = 24 px (WCAG 2.5.8), 44 px along the cube's side.
    expect(rule('.stage')).toContain('--cube-arrow: 1.5rem');
    expect(rule('.cubeArrow')).toContain('min-inline-size: var(--cube-arrow)');
    expect(rule('.cubeArrow')).toContain('min-block-size: var(--cube-arrow)');
    expect(rule('.cubeEdge')).toContain('--edge-depth: var(--cube-arrow)');
    // Only the buttons take the pointer: a drag between them still turns the model.
    expect(rule('.viewCube')).toContain('pointer-events: none');
    expect(rule('.cubeArrow')).toContain('pointer-events: auto');
    // The rail leaves the cube block its width (136 px + margins).
    expect(rule('.rail')).toContain(
      'inline-size: min(18rem, calc(100% - var(--cube-block) - 3 * var(--mish-space-2)))',
    );
    // Narrow: the open "Vzhled" starts below the whole block, arrows included.
    expect(rule(".appearanceDock[data-open='true'] .appearance")).toContain(
      'margin-block-start: calc(var(--cube-block) - var(--mish-size-target-min))',
    );
  });
});
