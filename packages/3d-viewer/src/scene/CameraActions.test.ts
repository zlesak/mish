import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  bindKeyboardControls,
  createCameraActions,
  DEFAULT_VIEW_DIRECTION,
  PRESET_DIRECTIONS,
  viewDirection,
  ROTATE_STEP,
  shortcutFor,
  ZOOM_FACTOR,
  type CameraActionOptions,
  type CameraActions,
  VIEW_PRESETS,
} from './CameraActions';

type Controls = { target: THREE.Vector3; update: ReturnType<typeof vi.fn>; minDistance: number; maxDistance: number };

function scene(options: CameraActionOptions = {}, distance = 4) {
  const camera = new THREE.PerspectiveCamera(45, 1);
  camera.position.set(0, 0, distance);
  const controls: Controls = {
    target: new THREE.Vector3(0, 0, 0),
    update: vi.fn(),
    minDistance: 0.01,
    maxDistance: 1e6,
  };
  const render = vi.fn();
  const center = vi.fn();
  const actions = createCameraActions(controls as never, camera, render, center, options);
  return { camera, controls, render, center, actions };
}

const distanceOf = (camera: THREE.PerspectiveCamera, controls: Controls) => camera.position.distanceTo(controls.target);
const thetaOf = (camera: THREE.PerspectiveCamera, controls: Controls) =>
  new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target)).theta;

function stubActions(): CameraActions & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    rotateUp: () => calls.push('up'),
    rotateDown: () => calls.push('down'),
    rotateLeft: () => calls.push('left'),
    rotateRight: () => calls.push('right'),
    zoomIn: () => calls.push('in'),
    zoomOut: () => calls.push('out'),
    panUp: () => calls.push('panUp'),
    panDown: () => calls.push('panDown'),
    panLeft: () => calls.push('panLeft'),
    panRight: () => calls.push('panRight'),
    reset: () => calls.push('reset'),
    view: (preset) => calls.push(`view:${preset}`),
  };
}

const key = (k: string, init: KeyboardEventInit = {}) =>
  new KeyboardEvent('keydown', { key: k, cancelable: true, ...init });

describe('createCameraActions', () => {
  it('turns the camera around the target and redraws', () => {
    const { camera, actions, render, controls } = scene();
    const before = camera.position.clone();

    actions.rotateLeft();

    expect(camera.position.equals(before)).toBe(false);
    expect(render).toHaveBeenCalled();
    expect(controls.update).toHaveBeenCalled();
    // Orbiting keeps the distance: it turns the view, it does not move away from the model.
    expect(camera.position.length()).toBeCloseTo(before.length(), 5);
  });

  it('never lets the camera reach the pole, where the view would flip', () => {
    const { camera, actions } = scene();
    camera.position.set(0, 4, 0);

    for (let i = 0; i < 100; i++) {
      actions.rotateUp();
    }

    // The clamp is 0.1; the round trip through spherical coordinates costs a few digits.
    const spherical = new THREE.Spherical().setFromVector3(camera.position.clone());
    expect(spherical.phi).toBeCloseTo(0.1, 6);
  });

  it('#268 "Výchozí pohled" flies back to the fixed default direction (the initial 3/4 front view), not the current one', () => {
    const viewFrom = vi.fn();
    const { camera, actions, center } = scene({ viewFrom });
    camera.position.set(0, 0, -5); // turned to the back
    actions.reset();
    expect(viewFrom).toHaveBeenCalledTimes(1);
    const direction = viewFrom.mock.calls[0]![0] as THREE.Vector3;
    expect(direction.distanceTo(new THREE.Vector3(-1.8, 0.6, 2.9).normalize())).toBeLessThan(1e-9);
    expect(direction.toArray()).toEqual([...DEFAULT_VIEW_DIRECTION]);
    expect(center).not.toHaveBeenCalled();
  });

  it('resetting without the scene hook delegates to the centring function', () => {
    const { actions, center, render } = scene();

    actions.reset();

    expect(center).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalled();
  });

  describe('#268 steps proportional to the model and the camera distance', () => {
    it('#268 zoom is multiplicative: one step divides or multiplies the distance by the same factor at any scale', () => {
      for (const start of [0.04, 4, 4000]) {
        const { camera, controls, actions } = scene({}, start);
        actions.zoomIn();
        expect(distanceOf(camera, controls)).toBeCloseTo(start / ZOOM_FACTOR, 6);
        actions.zoomOut();
        actions.zoomOut();
        expect(distanceOf(camera, controls)).toBeCloseTo(start * ZOOM_FACTOR, 6);
      }
    });

    it('#268 zoom stays on the line of sight towards the target', () => {
      const { camera, controls, actions } = scene();
      camera.position.set(3, 1, 2);
      const direction = camera.position.clone().normalize();
      actions.zoomIn();
      expect(camera.position.clone().normalize().distanceTo(direction)).toBeLessThan(1e-9);
      expect(controls.target.length()).toBe(0);
    });

    it('#268 zoom is clamped to the orbit limits (minDistance / maxDistance)', () => {
      const { camera, controls, actions } = scene({}, 4);
      controls.minDistance = 3.5;
      controls.maxDistance = 5;
      for (let i = 0; i < 20; i++) actions.zoomIn();
      expect(distanceOf(camera, controls)).toBeCloseTo(3.5, 9);
      for (let i = 0; i < 20; i++) actions.zoomOut();
      expect(distanceOf(camera, controls)).toBeCloseTo(5, 9);
    });

    it('#268 rotation turns by the full step when the camera is at the model’s fitted distance or farther', () => {
      const { camera, controls, actions } = scene({ getModelRadius: () => 1 }, 10);
      const before = thetaOf(camera, controls);
      actions.rotateRight();
      expect(thetaOf(camera, controls) - before).toBeCloseTo(ROTATE_STEP, 6);
    });

    it('#268 rotation gets finer when zoomed in close to the model, relative to its size', () => {
      // Close to a model of radius 1 (distance 1.5 = half the fitted distance): half the step.
      const near = scene({ getModelRadius: () => 1 }, 1.5);
      const before = thetaOf(near.camera, near.controls);
      near.actions.rotateRight();
      expect(thetaOf(near.camera, near.controls) - before).toBeCloseTo(ROTATE_STEP / 2, 6);

      // The same distance next to a model 100× smaller is far away: the full step again.
      const tiny = scene({ getModelRadius: () => 0.01 }, 1.5);
      const tinyBefore = thetaOf(tiny.camera, tiny.controls);
      tiny.actions.rotateRight();
      expect(thetaOf(tiny.camera, tiny.controls) - tinyBefore).toBeCloseTo(ROTATE_STEP, 6);
    });

    it('#268 rotation never drops below a quarter of the step, even inside the model', () => {
      const { camera, controls, actions } = scene({ getModelRadius: () => 1 }, 0.01);
      const before = thetaOf(camera, controls);
      actions.rotateLeft();
      expect(before - thetaOf(camera, controls)).toBeCloseTo(ROTATE_STEP / 4, 6);
    });
  });

  describe('#268 pan', () => {
    it('#268 pan moves the camera and its target together, sideways in the view, by a share of the visible height', () => {
      const { camera, controls, actions, render } = scene({}, 4);
      const visible = 2 * 4 * Math.tan(THREE.MathUtils.degToRad(45) / 2);

      actions.panRight();
      expect(controls.target.x).toBeCloseTo(visible * 0.1, 6);
      expect(camera.position.x).toBeCloseTo(visible * 0.1, 6);
      expect(controls.target.y).toBeCloseTo(0, 9);
      // Panning keeps the distance and the direction of view.
      expect(distanceOf(camera, controls)).toBeCloseTo(4, 9);
      expect(render).toHaveBeenCalled();

      actions.panLeft();
      actions.panUp();
      expect(controls.target.x).toBeCloseTo(0, 9);
      expect(controls.target.y).toBeCloseTo(visible * 0.1, 6);
      actions.panDown();
      expect(controls.target.y).toBeCloseTo(0, 9);
    });

    it('#268 the pan step follows the camera distance (10× farther = 10× longer step)', () => {
      const near = scene({}, 2);
      const far = scene({}, 20);
      near.actions.panRight();
      far.actions.panRight();
      expect(far.controls.target.x / near.controls.target.x).toBeCloseTo(10, 6);
    });

    it('#268 pan follows the view: seen from the side, "right" is along the view’s own right vector', () => {
      const { camera, controls, actions } = scene();
      camera.position.set(4, 0, 0);
      camera.lookAt(controls.target);
      actions.panRight();
      // Looking along −x with y up, the right of the view is −z.
      expect(controls.target.z).toBeLessThan(0);
      expect(Math.abs(controls.target.x)).toBeLessThan(1e-9);
    });
  });

  describe('#268 pan and zoom edge cases', () => {
    it('#268 seen from above, "up" pans in the plane of the screen, never along the line of sight', () => {
      const { camera, controls, actions } = scene();
      camera.position.set(0, 4, 4); // raised 45°
      const forward = controls.target.clone().sub(camera.position).normalize();
      actions.panUp();
      const move = controls.target.clone();
      expect(Math.abs(move.dot(forward))).toBeLessThan(1e-9);
      expect(move.length()).toBeGreaterThan(0);
      // Screen-up from 45° above is half towards the back (−z), half up.
      expect(move.z).toBeLessThan(0);
    });

    it('#268 zoom with the camera on its target (zero distance) leaves the camera where it is, never NaN', () => {
      const { camera, actions } = scene({}, 0);
      actions.zoomIn();
      actions.zoomOut();
      expect(camera.position.toArray().every(Number.isFinite)).toBe(true);
      expect(camera.position.length()).toBe(0);
    });
  });

  describe('#268 preset views (VUI: one per axis, ±X, ±Y, ±Z)', () => {
    it('#268 +Z looks at the model’s front: glTF models face +z (the seed model and the old app’s exports do)', () => {
      expect([...PRESET_DIRECTIONS['+z']]).toEqual([0, 0, 1]);
      expect([...PRESET_DIRECTIONS['-z']]).toEqual([0, 0, -1]);
      expect([...PRESET_DIRECTIONS['+x']]).toEqual([1, 0, 0]);
      expect([...PRESET_DIRECTIONS['-x']]).toEqual([-1, 0, 0]);
    });

    it.each(['+y', '-y'] as const)(
      'VUI %s shows the model along the vertical axis with its front (+z) at the top of the screen',
      (axis) => {
        const direction = new THREE.Vector3(...PRESET_DIRECTIONS[axis]).normalize();
        const camera = new THREE.PerspectiveCamera();
        camera.position.copy(direction.clone().multiplyScalar(5));
        camera.lookAt(0, 0, 0);
        camera.updateMatrixWorld();
        const screenUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
        expect(direction.y * (axis === '+y' ? 1 : -1)).toBeGreaterThan(0.99);
        expect(screenUp.z).toBeGreaterThan(0.99);
      },
    );

    it('#268 each preset asks the scene to view the model from its own direction', () => {
      const viewFrom = vi.fn();
      const { actions } = scene({ viewFrom });
      for (const preset of VIEW_PRESETS) actions.view(preset);
      const directions = viewFrom.mock.calls.map(([d]) => (d as THREE.Vector3).toArray().map((n) => Math.round(n) + 0));
      expect(VIEW_PRESETS).toEqual(['+x', '-x', '+y', '-y', '+z', '-z']);
      expect(directions).toEqual([
        [1, 0, 0],
        [-1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
        [0, 0, 1],
        [0, 0, -1],
      ]);
      // Unit vectors; ±Y are a hair off the pole, where the orbit would lose its up direction.
      for (const [d] of viewFrom.mock.calls) expect((d as THREE.Vector3).length()).toBeCloseTo(1, 9);
      expect(PRESET_DIRECTIONS['+y'][2]).not.toBe(0);
      expect(PRESET_DIRECTIONS['-y'][2]).not.toBe(0);
    });

    // #280 (DEVCR M1): an arrow or edge of the view cube steps over a pole and must come back the same way.
    it('#280 a step to ±Y from a side face approaches the pole a hair towards that face; without one it is the fixed preset', () => {
      expect([...viewDirection('+y', '+z')]).toEqual([0, 1, 0.01]);
      expect([...viewDirection('+y', '+x')]).toEqual([0.01, 1, 0]);
      expect([...viewDirection('+y', '-x')]).toEqual([-0.01, 1, 0]);
      expect([...viewDirection('-y', '-z')]).toEqual([0, -1, -0.01]);
      expect([...viewDirection('-y', '+x')]).toEqual([0.01, -1, 0]);
      // The face click and H / Shift + H: the anatomical orientation of #268, whatever the view before.
      expect(viewDirection('+y')).toBe(PRESET_DIRECTIONS['+y']);
      expect(viewDirection('-y')).toBe(PRESET_DIRECTIONS['-y']);
      // A pole has no side to come from; a side face is seen one way only.
      expect(viewDirection('+y', '-y')).toBe(PRESET_DIRECTIONS['+y']);
      expect(viewDirection('+x', '+z')).toBe(PRESET_DIRECTIONS['+x']);
      expect(viewDirection('-z', '+y')).toBe(PRESET_DIRECTIONS['-z']);
    });

    it('#290 an edge or corner is a vector: the scene is asked for its unit direction, whatever the length', () => {
      const viewFrom = vi.fn();
      const { actions } = scene({ viewFrom });
      actions.view([1, 0, 1]);
      actions.view([-1, 1, -1]);
      const sent = viewFrom.mock.calls.map(([d]) => d as THREE.Vector3);
      expect(sent[0]!.toArray().map((n) => Number(n.toFixed(6)))).toEqual([0.707107, 0, 0.707107]);
      expect(sent[1]!.toArray().map((n) => Number(n.toFixed(6)))).toEqual([-0.57735, 0.57735, -0.57735]);
      for (const d of sent) expect(d.length()).toBeCloseTo(1, 9);
    });

    it('#280 view(preset, from) asks the scene for that direction; view(preset) for the fixed one', () => {
      const viewFrom = vi.fn();
      const { actions } = scene({ viewFrom });
      actions.view('+y', '+z');
      actions.view('+y');
      actions.view('-y', '+x');
      const sent = viewFrom.mock.calls.map(([d]) =>
        (d as THREE.Vector3).toArray().map((n) => Math.sign(Number(n.toFixed(6))) + 0),
      );
      expect(sent).toEqual([
        [0, 1, 1],
        [0, 1, -1],
        [1, -1, 0],
      ]);
    });

    it('#268 without the scene hook a preset turns the camera around the target, keeping the distance', () => {
      const { camera, controls, actions } = scene({}, 4);
      camera.position.set(4, 0, 0);
      actions.view('+z');
      expect(camera.position.x).toBeCloseTo(0, 6);
      expect(camera.position.z).toBeCloseTo(4, 6);
      actions.view('-z');
      expect(camera.position.z).toBeCloseTo(-4, 6);
      expect(distanceOf(camera, controls)).toBeCloseTo(4, 6);
    });
  });
});

describe('shortcutFor (#268 one keymap for the canvas, the tooltips and the hint)', () => {
  it('#268 arrows rotate, Shift + arrows pan', () => {
    expect(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].map((k) => shortcutFor(key(k)))).toEqual([
      'rotateUp',
      'rotateDown',
      'rotateLeft',
      'rotateRight',
    ]);
    expect(
      ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].map((k) => shortcutFor(key(k, { shiftKey: true }))),
    ).toEqual(['panUp', 'panDown', 'panLeft', 'panRight']);
  });

  it('#286 L is the callouts key, in either case, never with Ctrl, Meta or Alt, and one command per press', () => {
    expect(['l', 'L'].map((k) => shortcutFor(key(k)))).toEqual(['callouts', 'callouts']);
    expect(shortcutFor(key('l', { ctrlKey: true }))).toBeNull();
    expect(shortcutFor(key('l', { repeat: true }))).toBeNull();
  });

  it('#268 letters for the views, the area and fullscreen, in either case', () => {
    expect(['p', 'B', 'h', 'Z', 'o', 'F', 'r'].map((k) => shortcutFor(key(k)))).toEqual([
      'view:+z',
      'view:+x',
      'view:+y',
      'view:-z',
      'focusArea',
      'fullscreen',
      'reset',
    ]);
  });

  it('VUI Shift + B and Shift + H show the opposite axes (−X, −Y); Shift changes no other letter', () => {
    expect(['b', 'B', 'h', 'H'].map((k) => shortcutFor(key(k, { shiftKey: true })))).toEqual([
      'view:-x',
      'view:-x',
      'view:-y',
      'view:-y',
    ]);
    expect(['P', 'Z', 'R', 'O', 'F'].map((k) => shortcutFor(key(k, { shiftKey: true })))).toEqual([
      'view:+z',
      'view:-z',
      'reset',
      'focusArea',
      'fullscreen',
    ]);
    expect(shortcutFor(key('B', { shiftKey: true, repeat: true }))).toBeNull();
  });

  it('#268 a held key repeats rotate, zoom and pan, but not the one-shot commands (views, R, O, F)', () => {
    const held = (k: string, init: KeyboardEventInit = {}) => shortcutFor(key(k, { repeat: true, ...init }));
    expect([held('ArrowLeft'), held('+'), held('ArrowUp', { shiftKey: true })]).toEqual([
      'rotateLeft',
      'zoomIn',
      'panUp',
    ]);
    expect(['p', 'b', 'h', 'z', 'r', 'o', 'f'].map((k) => held(k))).toEqual([null, null, null, null, null, null, null]);
  });

  it('#268 nothing with Ctrl, Meta or Alt (browser shortcuts) and nothing for other keys (Tab)', () => {
    expect(shortcutFor(key('+', { ctrlKey: true }))).toBeNull();
    expect(shortcutFor(key('f', { metaKey: true }))).toBeNull();
    expect(shortcutFor(key('ArrowLeft', { altKey: true }))).toBeNull();
    expect(shortcutFor(key('Tab'))).toBeNull();
  });
});

describe('bindKeyboardControls', () => {
  it('drives every camera operation the panel offers', () => {
    const canvas = document.createElement('canvas');
    const actions = stubActions();
    bindKeyboardControls(canvas, actions);

    ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', '+', '-', 'r', 'p', 'b', 'h', 'z'].forEach((k) => {
      canvas.dispatchEvent(key(k));
    });
    ['b', 'h'].forEach((k) => canvas.dispatchEvent(key(k, { shiftKey: true })));
    ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].forEach((k) =>
      canvas.dispatchEvent(key(k, { shiftKey: true })),
    );

    expect(actions.calls).toEqual([
      'up',
      'down',
      'left',
      'right',
      'in',
      'out',
      'reset',
      'view:+z',
      'view:+x',
      'view:+y',
      'view:-z',
      'view:-x',
      'view:-y',
      'panUp',
      'panDown',
      'panLeft',
      'panRight',
    ]);
  });

  it('leaves the host’s own shortcuts (area, fullscreen) unhandled for the viewer component', () => {
    const canvas = document.createElement('canvas');
    const actions = stubActions();
    bindKeyboardControls(canvas, actions);
    const focus = key('o');
    canvas.dispatchEvent(focus);
    expect(actions.calls).toEqual([]);
    expect(focus.defaultPrevented).toBe(false);
    // #286: nor does the scene take L (callouts): the component decides whether the key is one where it is offered.
    const callouts = key('l');
    canvas.dispatchEvent(callouts);
    expect(actions.calls).toEqual([]);
    expect(callouts.defaultPrevented).toBe(false);
  });

  it('leaves Tab alone so the scene is not a trap', () => {
    const canvas = document.createElement('canvas');
    const actions = stubActions();
    bindKeyboardControls(canvas, actions);

    const tab = key('Tab');
    canvas.dispatchEvent(tab);
    const shiftTab = key('Tab', { shiftKey: true });
    canvas.dispatchEvent(shiftTab);

    expect(actions.calls).toEqual([]);
    expect(tab.defaultPrevented).toBe(false);
    expect(shiftTab.defaultPrevented).toBe(false);
  });

  it('ignores shortcuts held with a modifier, which belong to the browser', () => {
    const canvas = document.createElement('canvas');
    const actions = stubActions();
    bindKeyboardControls(canvas, actions);

    canvas.dispatchEvent(key('+', { ctrlKey: true }));

    expect(actions.calls).toEqual([]);
  });

  it('stops listening once unbound', () => {
    const canvas = document.createElement('canvas');
    const actions = stubActions();
    const unbind = bindKeyboardControls(canvas, actions);

    unbind();
    canvas.dispatchEvent(key('ArrowUp'));

    expect(actions.calls).toEqual([]);
  });
});
