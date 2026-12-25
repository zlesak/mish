import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SceneCallbacks } from '../../src/scene/types';
import type { ViewerSelection } from '../../src/scene/ViewerController';
import { chooseArea } from '../areas';
import { renderWithI18n } from '../i18n';
import type { ViewerArea } from '../../src/react/areas';
import { ModelViewer, type ExploreViewerProps } from '../../src/react/ModelViewer';
import { faceTransform } from '../../src/react/cubeGeometry';
import { TIP_DELAY_MS } from '../../src/react/useHoverIntent';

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
    view: (preset: string) => void scene.calls.push(`view:${preset}`),
  };
});

vi.mock('../../src/scene/ViewerController', () => ({
  ViewerController: class {
    constructor(callbacks: SceneCallbacks) {
      scene.callbacks = callbacks;
    }
    // Asynchronous like the real one (WebGL, model loading): the camera operations arrive after the first render, as
    // in the browser – and as on a loaded CI runner, where a test that did not wait for them failed (#292).
    init() {
      return new Promise<void>((resolve) => setTimeout(resolve, 30));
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
      const { activeModelId, correctArea } = this.selection ?? {};
      const highlight = this.selection?.highlight ?? correctArea;
      if (!activeModelId || !highlight) return Promise.resolve(false);
      scene.focus.push([activeModelId, highlight.textureId, highlight.color]);
      return Promise.resolve(true);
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
  },
}));

// The cube's geometry is the real one; `faceTransform` (called for each face on every render of the cube) is counted,
// to tell a render of the cube from a turn written straight to the DOM (#280).
vi.mock('../../src/react/cubeGeometry', async (original) => {
  const real = await original<typeof import('../../src/react/cubeGeometry')>();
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

async function viewer(props: Partial<ExploreViewerProps> = {}) {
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
  // The camera operations reach the viewer only once the controller's init has resolved and React has rendered them
  // (CI, #292: a key pressed before that did nothing). Probed with R ("Výchozí pohled"), then forgotten.
  await waitFor(() => {
    press(canvas, 'r');
    expect(scene.calls).toContain('reset');
  });
  scene.calls = [];
  return { ...result, canvas };
}

/** The camera panel's button; the row of the selection has one of the same name (#668). */
const focusButton = () =>
  within(screen.getByRole('group', { name: 'Ovládání modelu' })).getByRole('button', { name: 'Zaměřit oblast' });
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

  it('a result without an answer: the button and O fly to the correct area', async () => {
    const user = userEvent.setup();
    const { canvas } = await viewer({ highlightedArea: null, correctArea: { textureId: 'parts1', color: '#00ff00' } });
    await openCameraPanel();
    await waitFor(() => expect(focusButton().hasAttribute('disabled')).toBe(false));
    await user.click(focusButton());
    press(canvas, 'o');
    expect(scene.focus).toEqual([
      ['femur', 'parts1', '#00ff00'],
      ['femur', 'parts1', '#00ff00'],
    ]);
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

    // The panel "Textura a oblasti" open over the model closes first (#668), the next Escape leaves.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(stage.getAttribute('data-fullscreen')).toBe('fallback');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(stage.hasAttribute('data-fullscreen')).toBe(false));

    await user.click(screen.getByRole('button', { name: 'Celá obrazovka' }));
    await waitFor(() => expect(stage.getAttribute('data-fullscreen')).toBe('fallback'));
    await user.click(screen.getByRole('button', { name: 'Ukončit celou obrazovku' }));
    await waitFor(() => expect(stage.hasAttribute('data-fullscreen')).toBe(false));
  });
});

describe('#613 the host’s content in full screen', () => {
  const content = (
    <label>
      <input type="radio" />A
    </label>
  );

  it('#613 is there only in full screen, beside the stage in the full screen element; the host hears of it', async () => {
    const heard: boolean[] = [];
    const { canvas, container, unmount } = await viewer({
      fullscreenContent: content,
      onFullscreenChange: (active) => void heard.push(active),
    });
    expect(screen.queryByRole('radio', { name: 'A' })).toBeNull();
    expect(heard).toEqual([]);
    await act(async () => void press(canvas, 'f'));
    const radio = await screen.findByRole('radio', { name: 'A' });
    expect(radio.closest('[data-fullscreen-root]')).toBeTruthy();
    expect(radio.closest('[data-tip-bounds]')).toBeNull();
    expect(container.querySelector('[data-fullscreen-content]')!.contains(radio)).toBe(true);
    expect(heard).toEqual([true]);
    // Leaving with the keyboard in the content: it goes to the scene, not to <body>.
    act(() => radio.focus());
    fireEvent.keyDown(radio, { key: 'Escape' });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('radio', { name: 'A' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(canvas));
    expect(heard.at(-1)).toBe(false);
    // A viewer that goes away in full screen says so too.
    await act(async () => void press(canvas, 'f'));
    await screen.findByRole('radio', { name: 'A' });
    unmount();
    expect(heard.at(-1)).toBe(false);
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

  it('#268 DEVCR R3: in native fullscreen the page is not inert, so the selection is announced once', async () => {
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
      // #668: the row of the selection is in the scene, so it is there in full screen too.
      expect(root.contains(announcing[0]!)).toBe(true);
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
    // #668: the number of areas stands after the name.
    expect(box).toHaveProperty('value', 'Části (2)');
    await user.click(box);
    const names = () =>
      within(document.getElementById(box.getAttribute('aria-controls')!)!)
        .queryAllByRole('option')
        .map((o) => o.textContent);
    expect(names()).toEqual(['Povrch', 'Části (2)', 'Svaly']);
    expect(screen.getByRole('option', { name: 'Části (2)' }).getAttribute('aria-selected')).toBe('true');
    await user.click(screen.getByRole('option', { name: 'Povrch' }));
    expect(onTextureChange).toHaveBeenCalledWith(null);
    // Search and keyboard work as in the area combobox.
    await user.clear(box);
    await user.type(box, 'svl');
    expect(names()).toEqual([]);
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
    const pickers = screen.getByTestId('specimen-panel');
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

  it('VUI a host with its own list (areaList hidden) gets no combobox and no empty rail plate; its selection still works', async () => {
    await viewer({
      areaList: 'hidden',
      areas: areas.map((area, i) => ({ ...area, letter: 'AB'[i]! })),
    });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByTestId('specimen-panel')).toBeNull();
  });

  it('VUI the open list is no taller than the room below the combobox in the stage (it clips)', async () => {
    const user = userEvent.setup();
    const { container } = await viewer({ textures, onTextureChange: vi.fn() });
    const stage = container.querySelector<HTMLElement>('[data-tip-bounds]')!;
    const combo = textureCombobox()!.parentElement!;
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
    await user.click(textureCombobox()!);
    const list = document.getElementById(textureCombobox()!.getAttribute('aria-controls')!)!;
    expect(list.style.getPropertyValue('--combo-room')).toBe(`${400 - 94 - 8}px`);
    await user.keyboard('{Escape}');
    // A very short stage: never below three options' worth.
    vi.spyOn(combo, 'getBoundingClientRect').mockReturnValue(rect(300, 344));
    await user.click(textureCombobox()!);
    expect(list.style.getPropertyValue('--combo-room')).toBe('128px');
  });

  it('VUI the stylesheet caps the list by the measured room; the stage is one column as wide as itself', () => {
    const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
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
    const pickers = screen.getByTestId('specimen-panel');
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
    const initial = cube.style.getPropertyValue('--cube-turn');
    expect(initial).toMatch(/^matrix3d\(/);
    const front = new THREE.PerspectiveCamera();
    front.position.set(0, 0, 5);
    front.lookAt(0, 0, 0);
    act(() => scene.callbacks!.onCameraTurn!(front.quaternion.toArray() as [number, number, number, number]));
    expect(cube.style.getPropertyValue('--cube-turn')).toBe('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)');
    expect(initial).not.toBe(cube.style.getPropertyValue('--cube-turn'));
  });

  it('VUI a focused or pointed face shows a caption with its name and key; Escape hides it (WCAG 1.4.13)', async () => {
    await viewer();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Zobrazit kostku pohledů' }));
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
    const { container } = await viewer({ textures, onTextureChange: vi.fn() });
    const stage = container.querySelector<HTMLElement>('[data-tip-bounds]')!;
    const combo = textureCombobox()!.parentElement!;
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 400));
    vi.spyOn(combo, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 50, 300, 44));
    act(() => textureCombobox()!.focus());
    // The box shows the chosen texture: marked, the key replaces it.
    act(() => (textureCombobox() as HTMLInputElement).select());
    await user.keyboard('a');
    const list = document.getElementById(textureCombobox()!.getAttribute('aria-controls')!)!;
    expect(list.hidden).toBe(false);
    expect(list.style.getPropertyValue('--combo-room')).toBe(`${400 - 94 - 8}px`);
  });

  it('VUI R2 (DEVCR m5): an Escape an inner control already took leaves the cube caption shown', async () => {
    await viewer();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Zobrazit kostku pohledů' }));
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

  const nextFrame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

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
      const rail = screen.getByTestId('specimen-panel').parentElement!;
      const panel = screen.getByRole('group', { name: 'Ovládání modelu' });
      const watched = observers.flatMap((o) => o.targets);
      expect(watched).toEqual(expect.arrayContaining([stage, panel]));
      // #808: a report is measured in the next frame.
      const resize = async () => {
        await act(() => observers.forEach((o) => o.callback()));
        await nextFrame();
      };
      rail.style.position = 'relative'; // the stylesheet's, which jsdom doesn't apply
      // 640 px stage (1280 px at 200 %): the rail (8..296) reaches over the open panel (269..632, from y 322).
      vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 8, 288, 464));
      const panelBox = vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(269, 322, 363, 150));
      await resize();
      expect(rail.style.getPropertyValue('--rail-room')).toBe(`${322 - 8 - 8}px`);
      // Folded, the panel is a narrow bar at the right: the rail takes the stage's height again.
      panelBox.mockReturnValue(new DOMRect(560, 370, 72, 102));
      await resize();
      expect(rail.style.getPropertyValue('--rail-room')).toBe('');
      // Narrow layout: the rail is `display: contents` (no box), the panel is below the model – nothing to cap.
      panelBox.mockReturnValue(new DOMRect(0, 322, 320, 150));
      vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 0, 0));
      await resize();
      expect(rail.style.getPropertyValue('--rail-room')).toBe('');
    });

    it('reads no geometry while the rail has no styles yet (WebKit: "ResizeObserver loop")', async () => {
      await viewer();
      const rail = screen.getByTestId('specimen-panel').parentElement!;
      rail.style.position = 'static';
      const measured = vi.spyOn(rail, 'getBoundingClientRect');
      act(() => observers.forEach((o) => o.callback()));
      await nextFrame();
      expect(measured).not.toHaveBeenCalled();
    });

    it('#808 a report writes nothing inside its delivery, and a frame still owed goes with the viewer', async () => {
      const { unmount } = await viewer();
      const rail = screen.getByTestId('specimen-panel').parentElement!;
      const panel = screen.getByRole('group', { name: 'Ovládání modelu' });
      rail.style.position = 'relative';
      vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 8, 288, 464));
      vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(269, 322, 363, 150));
      await nextFrame();
      rail.style.removeProperty('--rail-room');
      act(() => observers.forEach((o) => o.callback()));
      expect(rail.style.getPropertyValue('--rail-room')).toBe('');
      await nextFrame();
      expect(rail.style.getPropertyValue('--rail-room')).not.toBe('');

      rail.style.removeProperty('--rail-room');
      act(() => observers.forEach((o) => o.callback()));
      unmount();
      await nextFrame();
      expect(rail.style.getPropertyValue('--rail-room')).toBe('');
    });
  });

  it('VUI R2 the stylesheet: the rail is capped by the measured room and painted above the camera panel', () => {
    const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
    // The body of the first rule with exactly this selector – a plain text search, no pattern built from the selector.
    const rule = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      return start < 0 ? undefined : css.slice(start + selector.length + 2, css.indexOf('}', start));
    };
    expect(rule('.rail')).toContain('max-block-size: var(--rail-room, none)');
    expect(rule('.rail')).toContain('z-index: var(--rail-layer)');
    expect(rule('.stage')).toContain('--rail-layer: 2');
    expect(rule('.stage')).toContain('--controls-layer: 1');
    // Its own stacking context: the rail stays below the fullscreen notices, which lie over the stage.
    expect(rule('.stage')).toContain('isolation: isolate');
    // Full screen on a phone (#668): what is opened comes up over at most half of the model.
    expect(css).toMatch(/\[data-panel-content\],\s*\.stage\[data-fullscreen\] \.appearance \{[^}]*max-block-size: 50%/);
    // Narrow (#668): "Vzhled" lies in its own row below the model, never over it.
    expect(rule('  .appearanceDock')).toContain('grid-area: appearance');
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

// #302: the cube has no arrows; it starts folded, and a camera turn is written to the DOM only (React renders nothing).
describe('#302 view cube: no arrows, folded by default', () => {
  const cameraFrom = (x: number, y: number, z: number) => {
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(x, y, z);
    camera.lookAt(0, 0, 0);
    return camera.quaternion.toArray() as [number, number, number, number];
  };
  const turnTo = (x: number, y: number, z: number) => act(() => scene.callbacks!.onCameraTurn!(cameraFrom(x, y, z)));
  const cube = () => screen.getByRole('group', { name: 'Pohledy z os X, Y a Z' });
  const unfold = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'Zobrazit kostku pohledů' }));
  const caption = () => cube().querySelector<HTMLElement>('[data-tooltip]')!;

  it('#302 the viewer shows the cube folded; unfolded it has the 26 views, reset and the toggle, and no arrow', async () => {
    const user = userEvent.setup();
    await viewer();
    expect(cube().getAttribute('data-open')).toBe('false');
    expect(within(cube()).getAllByRole('button')).toHaveLength(1);
    await unfold(user);
    expect(cube().querySelector('[data-arrow]')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Nahoru|Dolů|Vlevo|Vpravo):/ })).toBeNull();
    const buttons = within(cube()).getAllByRole('button');
    // #290: the 26 views (6 faces first, then 12 edges and 8 corners), "Výchozí pohled" and the cube's own toggle.
    expect(buttons).toHaveLength(28);
    expect(buttons.slice(0, 6).every((b) => b.hasAttribute('data-axis'))).toBe(true);
    expect(buttons.slice(0, 26).every((b) => b.hasAttribute('data-view'))).toBe(true);
  });

  it('#302 a face, an edge and a corner still fly the camera (a view, no step from another face)', async () => {
    const user = userEvent.setup();
    await viewer();
    await unfold(user);
    await user.click(screen.getByRole('button', { name: 'Pohled z +X' }));
    await user.click(screen.getByRole('button', { name: 'Pohled z +X +Z' }));
    await user.click(screen.getByRole('button', { name: 'Pohled z +X +Y +Z' }));
    expect(scene.calls).toEqual(['view:+x', 'view:1,0,1', 'view:1,1,1']);
  });

  it('#280 the caption names a focused face with its key; Escape hides it', async () => {
    const user = userEvent.setup();
    await viewer();
    await unfold(user);
    const face = screen.getByRole('button', { name: 'Pohled z +X' });
    expect(caption().hidden).toBe(true);
    act(() => face.focus());
    expect(caption().hidden).toBe(false);
    expect(caption().textContent).toBe('Pohled z +X (B)');
    expect(press(face, 'Escape').defaultPrevented).toBe(true);
    expect(caption().hidden).toBe(true);
  });

  it('#302 a turn of the camera is written to the DOM only: React does not render the cube again', async () => {
    const user = userEvent.setup();
    await viewer();
    await unfold(user);
    const renders = () => vi.mocked(faceTransform).mock.calls.length / 6;
    const transform = () => screen.getByTestId('view-cube').style.getPropertyValue('--cube-turn');
    // The first turn may render once (React's bail-out of an unchanged state); a drag of 20 more frames none.
    turnTo(-1.8, 0.8, 2.9);
    const before = { renders: renders(), transform: transform() };
    for (let i = 1; i <= 20; i++) turnTo(-1.8 + i * 0.05, 0.8, 2.9);
    turnTo(5, 0.5, 1);
    expect(transform()).not.toBe(before.transform);
    expect(renders()).toBe(before.renders);
  });

  it('#280 stylesheet: only the buttons take the pointer, the cube block keeps clear of the rail and the panel', () => {
    const css = readFileSync(path.join(import.meta.dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
    const rule = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      return start < 0 ? undefined : css.slice(start + selector.length + 2, css.indexOf('}', start));
    };
    // Only the buttons take the pointer: a drag between them still turns the model.
    expect(rule('.viewCube')).toContain('pointer-events: none');
    // The rail leaves the cube block its width (#287: 96 px + margins).
    expect(rule('.rail')).toContain(
      'inline-size: min(18rem, calc(100% - var(--cube-block) - 3 * var(--mish-space-2)))',
    );
  });
});

describe('#452 the control help moved behind "?"', () => {
  const helpButton = () => screen.getByRole('button', { name: 'Nápověda k ovládání' });
  const helpPanel = () => document.querySelector<HTMLElement>('[data-toggletip-panel]');

  it('no help paragraph under the scene: the canvas description is the same text, in the DOM but visually hidden', async () => {
    const { canvas, container } = await viewer();
    const hint = document.getElementById(canvas.getAttribute('aria-describedby')!)!;
    expect(hint.textContent).toContain('Klávesnice: šipky otáčejí modelem');
    expect(hint.textContent).toContain('Kostka pohledů');
    expect(hint.className).toMatch(/visuallyHidden/);
    expect(hint.className).not.toMatch(/\bhint\b|_hint_/);
    // Nothing else on the page shows the text while the help is closed.
    const shown = [...container.querySelectorAll('p')].filter(
      (p) => p !== hint && p.textContent?.includes('Klávesnice: šipky'),
    );
    expect(shown).toEqual([]);
    // The "?" button tells screen readers the same text.
    expect(helpButton().getAttribute('aria-describedby')).toBe(hint.id);
  });

  it('"?" opens the help with the same text inside the fullscreen root; Escape closes it and the focus is on "?"', async () => {
    const user = userEvent.setup();
    const { canvas, container } = await viewer();
    const hint = document.getElementById(canvas.getAttribute('aria-describedby')!)!;
    const root = container.querySelector('[data-fullscreen-root]')!;
    await user.click(helpButton());
    expect(helpButton().getAttribute('aria-expanded')).toBe('true');
    expect(helpPanel()?.textContent).toBe(hint.textContent);
    expect(root.contains(helpPanel())).toBe(true);
    await user.keyboard('{Escape}');
    expect(helpPanel()).toBeNull();
    expect(document.activeElement).toBe(helpButton());
  });

  it('keyboard: Tab to "?" shows the help, Tab on hides it', async () => {
    const user = userEvent.setup();
    await viewer();
    act(() => screen.getByRole('button', { name: 'Celá obrazovka' }).focus());
    await user.tab();
    expect(document.activeElement).toBe(helpButton());
    expect(helpPanel()).not.toBeNull();
    await user.tab();
    expect(helpPanel()).toBeNull();
  });

  it('in the fullscreen fallback the help is inside the covering element (not inert); its Escape keeps fullscreen', async () => {
    const user = userEvent.setup();
    const { canvas, container } = await viewer();
    const root = container.querySelector('[data-fullscreen-root]')!;
    press(canvas, 'f');
    await waitFor(() => expect(root.getAttribute('data-fullscreen')).toBe('fallback'));
    await user.click(helpButton());
    expect(root.contains(helpPanel())).toBe(true);
    expect(helpPanel()!.closest('[inert]')).toBeNull();
    await user.keyboard('{Escape}');
    expect(helpPanel()).toBeNull();
    expect(root.getAttribute('data-fullscreen')).toBe('fallback');
    // Then the open panel "Textura a oblasti" closes (#668), and the next Escape leaves fullscreen.
    await user.keyboard('{Escape}');
    expect(root.getAttribute('data-fullscreen')).toBe('fallback');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(root.hasAttribute('data-fullscreen')).toBe(false));
  });
});

describe('#452 round 3: Tab through a scrolling help never loops (DEVCR r2-m1)', () => {
  afterEach(() => vi.restoreAllMocks());
  const helpButton = () => screen.getByRole('button', { name: 'Nápověda k ovládání' });

  /** "?" is the stage's last control here (the pad folded): Tab → region → "?" closed → on, never back into the region. */
  async function tabThrough(user: ReturnType<typeof userEvent.setup>) {
    act(() => screen.getByRole('button', { name: /celou obrazovk|Celá obrazovka/ }).focus());
    await user.tab();
    expect(document.activeElement).toBe(helpButton());
    const region = await screen.findByRole('region', { name: 'Nápověda k ovládání' });
    await user.tab();
    expect(document.activeElement).toBe(region);
    await user.tab();
    expect(document.querySelector('[data-toggletip-panel]')).toBeNull();
    expect(document.activeElement).toBe(helpButton());
    expect(helpButton().getAttribute('aria-expanded')).toBe('false');
    await user.tab();
    expect(document.activeElement).not.toBe(helpButton());
    expect(screen.queryByRole('region', { name: 'Nápověda k ovládání' })).toBeNull();
  }

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
  });

  it('on the page', async () => {
    const user = userEvent.setup();
    await viewer();
    await tabThrough(user);
  });

  it('in the fullscreen fallback (the rest of the page inert)', async () => {
    const user = userEvent.setup();
    const { canvas, container } = await viewer();
    const root = container.querySelector('[data-fullscreen-root]')!;
    press(canvas, 'f');
    await waitFor(() => expect(root.getAttribute('data-fullscreen')).toBe('fallback'));
    await tabThrough(user);
    expect(root.getAttribute('data-fullscreen')).toBe('fallback');
  });
});
