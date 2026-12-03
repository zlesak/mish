import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SceneCallbacks } from '../scene/types';
import type { ViewerSelection } from '../scene/ViewerController';
import { chooseArea } from '../test/areas';
import { renderWithI18n } from '../test/i18n';
import type { ViewerArea } from './areas';
import { ModelViewer, type ModelViewerProps } from './ModelViewer';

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

describe('#268 "Zaměřit oblast" in the viewer', () => {
  it('#268 disabled until an area is selected, then flies to that area through the controller’s focusSelectedArea', async () => {
    const user = userEvent.setup();
    await viewer();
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
    const button = await screen.findByRole('button', { name: 'Přiblížit' });
    button.focus();
    // Each handled key is consumed: an arrow on a focused button must not also scroll the page (DEVCR R2 m1a).
    const handled = [
      press(button, '+'),
      press(button, 'ArrowLeft', { shiftKey: true }),
      press(button, 'r'),
      press(button, 'h'),
    ];
    expect(scene.calls).toEqual(['zoomIn', 'panLeft', 'reset', 'view:top']);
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
