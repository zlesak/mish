import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_VIEW_DIRECTION, ROTATE_STEP } from '../../src/scene/CameraActions';
import { CameraRig, type CameraRigDeps } from '../../src/scene/CameraRig';
import { SceneSetup } from '../../src/scene/SceneSetup';

/** A rig with a real camera and a 1 × 1 × 1 model; the orbit controls only hold the target and report gestures. */
function createRig({ attach = true, host = {} as CameraRigDeps['host'] } = {}) {
  const model = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  const deps = {
    host,
    model: vi.fn((): THREE.Object3D | null => model),
    render: vi.fn(),
    start: vi.fn(),
    frame: vi.fn(),
  } satisfies CameraRigDeps;
  const rig = new CameraRig(deps);
  const camera = new THREE.PerspectiveCamera(45, 1.5);
  const controls = Object.assign(new THREE.EventDispatcher<{ start: object }>(), {
    target: new THREE.Vector3(),
    update: vi.fn((_delta?: number) => true),
    minDistance: 0.01,
    maxDistance: 100,
  });
  const canvas = document.createElement('canvas');
  const bind = () => rig.attach(camera, controls as unknown as OrbitControls, canvas);
  if (attach) bind();
  return { rig, deps, model, camera, controls, canvas, bind };
}

/** A frame long after the running flight's end. */
function land(rig: CameraRig) {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
  rig.step();
  clock.mockRestore();
}

const direction = (camera: THREE.Camera, controls: { target: THREE.Vector3 }) =>
  camera.position.clone().sub(controls.target).normalize();

const reducedMotion = (matches: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: matches && query.includes('reduce'), media: query }));

describe('the camera before it is attached', () => {
  it('has no view, operations or focus view, and moves nothing', () => {
    const { rig, deps, model } = createRig({ attach: false });
    rig.setView({ position: new THREE.Vector3(1, 2, 3), target: new THREE.Vector3() });
    rig.flyTo(new THREE.Vector3(), new THREE.Vector3());
    rig.fit(model);
    rig.showDefaultView();
    rig.step();
    rig.follow();
    expect([rig.camera, rig.controls, rig.actions, rig.getView(), rig.focusView()]).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(rig.flying).toBe(false);
    expect(deps.start).not.toHaveBeenCalled();
    expect(deps.render).not.toHaveBeenCalled();
  });

  it('#615 a view held before the attachment counts the camera input after it', () => {
    const { rig, canvas, bind } = createRig({ attach: false });
    const held = rig.holdView();
    bind();
    expect(held()).toBe(true);
    canvas.dispatchEvent(new Event('pointerdown'));
    expect(held()).toBe(false);
    expect(rig.sinceRequest()()).toBe(false); // counted from the held request, not from now
  });

  it('without a held view, input counts from now', () => {
    const { rig, canvas } = createRig();
    canvas.dispatchEvent(new Event('pointerdown'));
    const untouched = rig.sinceRequest();
    expect(untouched()).toBe(true);
    canvas.dispatchEvent(new Event('wheel'));
    expect(untouched()).toBe(false);
  });
});

describe('flights', () => {
  it('#268 a preset view fits the current model seen from that direction and flies there', () => {
    const { rig, deps, model, camera, controls } = createRig();
    const fit = SceneSetup.fitCameraToBox(
      camera,
      controls,
      new THREE.Box3().setFromObject(model),
      1.2,
      new THREE.Vector3(0, 0, 1),
    );

    rig.actions!.view('+z');

    expect(rig.flying).toBe(true);
    expect(deps.start).toHaveBeenCalledTimes(1);
    expect(deps.render).toHaveBeenCalledTimes(1);
    land(rig);
    expect(rig.flying).toBe(false);
    expect(camera.position.distanceTo(fit.targetPos)).toBeLessThan(1e-9);
    expect(controls.target.distanceTo(fit.center)).toBeLessThan(1e-9);
  });

  it('#268 a preset flight orbits around the model (front → back passes beside it, not through it)', () => {
    const { rig, model, camera, controls } = createRig();
    // The distance the preset fits the model from: the flight starts at it too, on the opposite side.
    const box = new THREE.Box3().setFromObject(model);
    const fit = SceneSetup.fitCameraToBox(camera, controls, box, 1.2, new THREE.Vector3(0, 0, -1));
    const radius = fit.targetPos.length();
    camera.position.set(0, 0, radius);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    rig.actions!.view('-z');

    now.mockReturnValue(1_000 + 750); // half-way (the eased progress is 0.5 there too)
    rig.step();
    expect(camera.position.length()).toBeCloseTo(radius, 6);
    now.mockReturnValue(1_000 + 1_500);
    rig.step();
    expect(camera.position.distanceTo(new THREE.Vector3(0, 0, -radius))).toBeLessThan(1e-9);
  });

  it('#268 other flights (model load, area) keep the straight line', () => {
    const { rig, camera } = createRig();
    camera.position.set(0, 0, 5);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    rig.flyTo(new THREE.Vector3(0, 0, -5), new THREE.Vector3(0, 0, 0));
    now.mockReturnValue(1_750);
    rig.step();
    expect(camera.position.length()).toBeCloseTo(0, 6);
  });

  it('a flight is over once its time has passed, and arrives once', () => {
    const { rig, camera, controls } = createRig();
    const arrived = vi.fn();
    rig.flyTo(new THREE.Vector3(1, 1, 1), new THREE.Vector3(1, 0, 0), arrived);
    expect(rig.flying).toBe(true);
    expect(arrived).not.toHaveBeenCalled();

    land(rig);
    land(rig);

    expect(rig.flying).toBe(false);
    expect(camera.position.toArray()).toEqual([1, 1, 1]);
    expect(controls.target.toArray()).toEqual([1, 0, 0]);
    expect(arrived).toHaveBeenCalledTimes(1);
  });

  it('fits the camera to a model: flies to its centre, limits and clipping in proportion, the loop started', () => {
    const { rig, deps, model, camera, controls } = createRig();
    model.position.set(1, 2, 3);
    model.updateMatrixWorld();

    rig.fit(model);

    expect(rig.flying).toBe(true);
    expect(deps.start).toHaveBeenCalledTimes(1);
    expect(controls.minDistance).toBeCloseTo((Math.sqrt(3) / 2) * 0.01, 9);
    expect(camera.far).toBeGreaterThan(camera.near);
    land(rig);
    expect(controls.target.toArray()).toEqual([1, 2, 3]);
  });

  it('#615 a fit during a flight keeps the direction the camera is heading to, not where it is', () => {
    const { rig, model, camera, controls } = createRig();
    camera.position.set(0, 5, 0);
    rig.flyTo(new THREE.Vector3(0, 0, 4), new THREE.Vector3());

    rig.fit(model);
    land(rig);

    expect(direction(camera, controls).distanceTo(new THREE.Vector3(0, 0, 1))).toBeLessThan(1e-9);

    // Nothing flying (the user stopped it, or it arrived): the direction the camera has.
    rig.setView({ position: new THREE.Vector3(5, 0, 0), target: new THREE.Vector3() });
    rig.fit(model);
    land(rig);
    expect(direction(camera, controls).distanceTo(new THREE.Vector3(1, 0, 0))).toBeLessThan(1e-9);
  });

  it('#724 a view from before: a running flight ends, a view asked for meanwhile still comes', () => {
    const { rig, camera } = createRig();
    rig.flyTo(new THREE.Vector3(0, 0, 4), new THREE.Vector3());
    const still = rig.holdView(); // "show the whole model", pressed while the model of a retry loads

    rig.setView({ position: new THREE.Vector3(1, 2, 3), target: new THREE.Vector3() });

    expect(rig.flying).toBe(false);
    expect(camera.position.toArray()).toEqual([1, 2, 3]);
    expect(rig.getView()!.position.toArray()).toEqual([1, 2, 3]);
    expect(still()).toBe(true);
  });

  it('#720 the view handed out is a copy: changing it moves nothing', () => {
    const { rig, camera, controls } = createRig();
    const before = [camera.position.toArray(), controls.target.toArray()];
    const view = rig.getView()!;
    view.position.set(9, 9, 9);
    view.target.set(9, 9, 9);
    expect([camera.position.toArray(), controls.target.toArray()]).toEqual(before);
  });

  it('a reduced-motion jump ends the running flight, which neither moves on nor arrives', () => {
    const { rig, camera } = createRig();
    const arrived = vi.fn();
    rig.flyTo(new THREE.Vector3(1, 1, 1), new THREE.Vector3(), arrived);

    reducedMotion(true);
    rig.flyTo(new THREE.Vector3(0, 0, 5), new THREE.Vector3());

    expect(rig.flying).toBe(false);
    land(rig);
    expect(camera.position.toArray()).toEqual([0, 0, 5]);
    expect(arrived).not.toHaveBeenCalled();
  });

  it('#615 the default view asked for by the app is not camera input', () => {
    const { rig, camera, controls } = createRig();
    const still = rig.holdView();

    rig.showDefaultView();
    land(rig);

    expect(still()).toBe(true);
    const wanted = new THREE.Vector3(...DEFAULT_VIEW_DIRECTION).normalize();
    expect(direction(camera, controls).distanceTo(wanted)).toBeLessThan(1e-9);
  });

  it('prefers-reduced-motion: a fit jumps there at once, drawn and arrived', () => {
    reducedMotion(true);
    const { rig, deps, model, camera, controls } = createRig();
    const arrived = vi.fn();

    rig.flyTo(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 1, 0), arrived);

    expect(rig.flying).toBe(false);
    expect(camera.position.toArray()).toEqual([0, 0, 5]);
    expect(controls.target.toArray()).toEqual([0, 1, 0]);
    expect(deps.render).toHaveBeenCalledTimes(1);
    expect(arrived).toHaveBeenCalledTimes(1);

    rig.fit(model);
    expect(rig.flying).toBe(false);
    expect(controls.target.toArray()).toEqual([0, 0, 0]);
    expect(deps.render).toHaveBeenCalledTimes(2);
    expect(deps.start).toHaveBeenCalledTimes(1);
  });

  it('#268 prefers-reduced-motion: a preset or the default view jumps there at once, no orbit flight', () => {
    reducedMotion(true);
    const { rig, model, camera, controls } = createRig();
    model.position.set(0, 0.5, 0);
    model.updateMatrixWorld();
    camera.position.set(0, 0, 5);

    rig.actions!.view('-z');

    expect(rig.flying).toBe(false);
    expect(controls.target.toArray()).toEqual([0, 0.5, 0]);
    expect(direction(camera, controls).distanceTo(new THREE.Vector3(0, 0, -1))).toBeLessThan(1e-9);
  });
});

describe('the user takes the camera', () => {
  const fly = (rig: CameraRig, arrived: () => void) => {
    rig.flyTo(new THREE.Vector3(0, 0, 2), new THREE.Vector3(), arrived);
    expect(rig.flying).toBe(true);
  };

  it.each([
    ['a camera operation (panel button)', (s: ReturnType<typeof createRig>) => s.rig.actions!.rotateLeft()],
    [
      'a camera key on the canvas (zoom)',
      (s: ReturnType<typeof createRig>) => {
        s.canvas.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }));
      },
    ],
    [
      'a press on the canvas',
      (s: ReturnType<typeof createRig>) => {
        s.canvas.dispatchEvent(new Event('pointerdown'));
      },
    ],
    [
      'a wheel on the canvas',
      (s: ReturnType<typeof createRig>) => {
        s.canvas.dispatchEvent(new Event('wheel'));
      },
    ],
    [
      'an orbit gesture (controls start)',
      (s: ReturnType<typeof createRig>) => {
        s.controls.dispatchEvent({ type: 'start' });
      },
    ],
  ] as const)('#268 %s stops the flight where it is (no arrival), and takes the view', (_name, input) => {
    const subject = createRig();
    const arrived = vi.fn();
    fly(subject.rig, arrived);
    const still = subject.rig.holdView();

    input(subject);

    expect(subject.rig.flying).toBe(false);
    expect(still()).toBe(false);
    land(subject.rig);
    expect(arrived).not.toHaveBeenCalled();
  });

  it('after unbind nothing is listening and there are no operations; also when unbound twice', () => {
    const { rig, canvas, controls } = createRig();
    rig.unbind();
    rig.unbind();
    expect(rig.actions).toBeNull();
    fly(rig, vi.fn());
    canvas.dispatchEvent(new Event('pointerdown'));
    canvas.dispatchEvent(new Event('wheel'));
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }));
    controls.dispatchEvent({ type: 'start' });
    expect(rig.flying).toBe(true);
  });

  it('attached again, a key moves the camera once', () => {
    const { canvas, controls, bind } = createRig();
    bind();
    controls.update.mockClear();
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true }));
    expect(controls.update).toHaveBeenCalledTimes(1);
  });

  it('attached again, the interrupts of the first attachment are gone: unbound, nothing stops a flight', () => {
    const { rig, canvas, controls, bind } = createRig();
    bind();
    rig.unbind();
    fly(rig, vi.fn());
    canvas.dispatchEvent(new Event('pointerdown'));
    canvas.dispatchEvent(new Event('wheel'));
    controls.dispatchEvent({ type: 'start' });
    expect(rig.flying).toBe(true);
  });

  it('#268 presets and R orbit to their direction, after stopping a running flight', () => {
    const { rig, camera, controls } = createRig();
    const arrived = vi.fn();
    fly(rig, arrived);

    rig.actions!.view('-z');
    land(rig);
    expect(direction(camera, controls).distanceTo(new THREE.Vector3(0, 0, -1))).toBeLessThan(1e-9);
    expect(arrived).not.toHaveBeenCalled();

    rig.actions!.reset();
    land(rig);
    const wanted = new THREE.Vector3(...DEFAULT_VIEW_DIRECTION).normalize();
    expect(direction(camera, controls).distanceTo(wanted)).toBeLessThan(1e-9);
  });
});

describe('the frame', () => {
  it('#295 the controls get the seconds since the previous frame (none for the first), capped, and a pause starts over', () => {
    const { rig, controls } = createRig();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    rig.step(); // the first frame
    clock.mockReturnValue(1_000 + 1000 / 120);
    rig.step();
    clock.mockReturnValue(1_000 + 1000 / 120 + 1000 / 60);
    rig.step();
    clock.mockReturnValue(60_000); // a stalled tab
    rig.step();
    expect(controls.update.mock.calls.map(([delta]) => delta)).toEqual([
      undefined,
      expect.closeTo(1 / 120, 6),
      expect.closeTo(1 / 60, 6),
      0.1,
    ]);
    rig.pause();
    rig.step();
    expect(controls.update.mock.calls.at(-1)![0]).toBeUndefined();
  });

  it('VUI reports the camera’s orientation when it changes, and only then', () => {
    const onCameraTurn = vi.fn();
    const { rig, camera } = createRig({ host: { onCameraTurn } });
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);

    rig.follow();
    expect(onCameraTurn).toHaveBeenCalledTimes(1);
    expect(onCameraTurn.mock.calls[0]![0]).toEqual(camera.quaternion.toArray());

    rig.follow(); // nothing moved: no new report (the cube is not touched every frame)
    expect(onCameraTurn).toHaveBeenCalledTimes(1);

    camera.position.set(5, 0, 0);
    camera.lookAt(0, 0, 0);
    rig.follow();
    expect(onCameraTurn).toHaveBeenCalledTimes(2);
    expect(onCameraTurn.mock.calls[1]![0]).toEqual(camera.quaternion.toArray());
  });

  it('keeps the clipping planes proportional to the distance while the user zooms close', () => {
    const { rig, camera } = createRig();
    camera.position.set(0, 0, 0.5);
    const projection = vi.spyOn(camera, 'updateProjectionMatrix');
    rig.follow();
    expect(projection).toHaveBeenCalledTimes(1);
    rig.follow(); // the planes are where they belong
    expect(projection).toHaveBeenCalledTimes(1);
    expect(camera.near).toBeCloseTo(0.5 / 80, 9);
    expect(camera.far).toBeCloseTo(camera.near + (Math.sqrt(3) / 2) * 30 + 0.5 - camera.near, 9);
  });
});

describe('what depends on the model and the camera', () => {
  it('#268 the camera steps scale with the size of the current model, none without a model', () => {
    const { rig, deps, camera, controls } = createRig();
    const turned = (distance: number) => {
      rig.setView({ position: new THREE.Vector3(0, 0, distance), target: new THREE.Vector3() });
      rig.actions!.rotateRight();
      return Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z);
    };
    // The 1 × 1 × 1 box: half its diagonal; the full step from three radii.
    const fitted = 3 * (Math.sqrt(3) / 2);
    expect(turned(fitted)).toBeCloseTo(ROTATE_STEP, 9);
    expect(turned(fitted / 2)).toBeCloseTo(ROTATE_STEP / 2, 9);
    deps.model.mockReturnValue(null);
    expect(turned(fitted / 2)).toBeCloseTo(ROTATE_STEP, 9);
  });

  it('gives the area focus the field of view, aspect and orbit limits', () => {
    const { rig } = createRig();
    expect(rig.focusView()).toEqual({
      fovY: Math.PI / 4,
      aspect: 1.5,
      minDistance: 0.01,
      maxDistance: 100,
      // The view on screen, then the default one: kept where they show the area (#1001).
      preferred: [expect.any(Array), [...DEFAULT_VIEW_DIRECTION]],
    });
  });
});

it('a view set from outside and a flight ask for a frame', () => {
  const { rig, deps } = createRig();

  rig.setView({ position: new THREE.Vector3(1, 2, 3), target: new THREE.Vector3() });
  expect(deps.frame).toHaveBeenCalledTimes(1);

  rig.flyTo(new THREE.Vector3(3, 2, 1), new THREE.Vector3());
  expect(deps.frame).toHaveBeenCalledTimes(2);
});

describe('a model put into the scene (#835)', () => {
  const towards = (camera: THREE.Camera, controls: { target: THREE.Vector3 }) =>
    direction(camera, controls)
      .toArray()
      .map((v) => Math.round(v * 1000) / 1000 || 0);

  it('ends a running flight: nothing moves it from where it stands', () => {
    const { rig, model, camera } = createRig();
    rig.flyTo(new THREE.Vector3(9, 9, 9), new THREE.Vector3(5, 5, 5));
    rig.place(model);
    const stands = camera.position.clone();
    expect(rig.flying).toBe(false);
    land(rig);
    expect(camera.position.distanceTo(stands)).toBe(0);
  });

  it('is seen from the direction a running flight was heading to', () => {
    const { rig, model, camera, controls } = createRig();
    camera.position.set(0, 0, 3);
    rig.flyTo(new THREE.Vector3(3, 0, 0), new THREE.Vector3());
    rig.place(model);
    expect(towards(camera, controls)).toEqual([1, 0, 0]);
  });
});

describe('#1001 the model cannot be moved out of the window', () => {
  it('a target panned beyond the model comes back to its box, the camera with it', () => {
    const { rig, camera, controls } = createRig();
    camera.position.set(7, 0, 3);
    controls.target.set(7, 0, 0);
    Object.assign(controls, { enabled: true });
    rig.step();
    expect(controls.target.toArray()).toEqual([0.5, 0, 0]);
    expect(camera.position.toArray()).toEqual([0.5, 0, 3]);
  });
});
