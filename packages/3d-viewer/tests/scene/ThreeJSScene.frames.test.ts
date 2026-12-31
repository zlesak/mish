import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AreaFocus } from '../../src/scene/areaFocus';
import { createStageControl } from '../../src/scene/StageControl';
import { TextureManager } from '../../src/scene/TextureManager';
import type { CameraRig } from '../../src/scene/CameraRig';
import { AREA_FOCUSED_MARK } from '../../src/scene/AreaFocusCoordinator';
import { ThreeJSScene } from '../../src/scene/ThreeJSScene';
import type { SceneCallbacks } from '../../src/scene/types';

// A frame is drawn only when one is asked for: at rest nothing is drawn and no animation frame is waiting.

/** What the last frame showed, and how many there were. */
const screen = { frames: 0, shows: '' };

/** Everything a frame shows that the viewer changes. */
function picture(scene: THREE.Scene, camera: THREE.Camera): string {
  const meshes: unknown[] = [];
  scene.traverse((object) => {
    const { material } = object as THREE.Mesh;
    if (!material) return;
    for (const m of [material].flat() as THREE.MeshStandardMaterial[])
      meshes.push([object.uuid, m.uuid, m.map?.uuid, m.map?.version]);
  });
  return JSON.stringify([
    (scene.background as THREE.Color | null)?.getHex(),
    meshes,
    camera.matrixWorld.elements,
    (camera as THREE.PerspectiveCamera).projectionMatrix.elements,
  ]);
}

vi.mock('../../src/scene/SceneSetup', async (importOriginal) => {
  const { SceneSetup } = await importOriginal<typeof import('../../src/scene/SceneSetup')>();
  return {
    SceneSetup: {
      ...SceneSetup,
      createRenderer: (canvas: HTMLCanvasElement) => ({
        domElement: canvas,
        render: (scene: THREE.Scene, camera: THREE.Camera) => {
          camera.updateMatrixWorld();
          screen.frames++;
          screen.shows = picture(scene, camera);
        },
        setSize: vi.fn(),
        setPixelRatio: vi.fn(),
        setAnimationLoop: vi.fn(),
        debug: {},
        dispose: vi.fn(),
        forceContextLoss: vi.fn(),
      }),
    },
  };
});

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nf 1/1 2/2 3/3\n';
let waiting = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
let now = 0;

/** Runs the animation frames asked for until none is; fails when the loop does not come to rest. */
function rest(limit = 500) {
  for (let i = 0; waiting.size; i++) {
    if (i === limit) throw new Error('the render loop does not come to rest');
    rest1();
  }
}

/** Runs the frames waiting now. */
function rest1() {
  const due = [...waiting.values()];
  waiting = new Map();
  now += 16;
  due.forEach((callback) => callback(now));
}

/** Lets an operation that waits for a frame finish, then rests. */
async function settled(operation: unknown) {
  let done = false;
  const finished = Promise.resolve(operation).then(() => (done = true));
  // The first one loads the OBJ loader's code.
  for (let i = 0; !done && i < 2000; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    rest();
  }
  await finished;
  rest();
}

beforeEach(() => {
  waiting = new Map();
  screen.frames = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    waiting.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => waiting.delete(id));
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(OBJ)),
  );
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const element = createElement(tag);
    if (tag === 'img')
      Object.defineProperty(element, 'src', { set: () => (element as HTMLImageElement).onload?.(new Event('load')) });
    return element;
  }) as typeof document.createElement);
});

async function shown(callbacks: SceneCallbacks = {}) {
  const scene = new ThreeJSScene(callbacks);
  const canvas = document.createElement('canvas');
  const parent = document.createElement('div');
  parent.append(canvas);
  document.body.append(parent);
  await settled(scene.init(canvas));
  await settled(scene.loadModel('/a.obj', 'a', true, null));
  await settled(scene.showModelById('a'));
  await settled(scene.addMainTexture('/main', 'a'));
  await settled(scene.addOtherTexture('/parts', 'parts', 'a'));
  await settled(scene.switchToMainTexture('a'));
  return { scene, canvas };
}

/** Each change of the scene: after it a frame is drawn that shows what is there, then the loop rests again. */
const changes: Record<string, (scene: ThreeJSScene) => unknown> = {
  showModelById: (s) => s.loadModel('/b.obj', 'b', false, null).then(() => s.showModelById('b')),
  leaveStage: (s) => s.leaveStage(),
  removeModel: (s) => s.removeModel('a'),
  clear: (s) => s.clear(),
  addMainTexture: (s) => s.addMainTexture('/main2', 'a'),
  removeMainTexture: (s) => s.removeMainTexture('a'),
  addOtherTexture: (s) => s.addOtherTexture('/parts2', 'parts', 'a'),
  removeOtherTexture: (s) => s.switchOtherTexture('a', 'parts').then(() => s.removeOtherTexture('a', 'parts')),
  switchOtherTexture: (s) => s.switchOtherTexture('a', 'parts'),
  switchToMainTexture: (s) => s.switchToMainTexture('a'),
  setBackground: (s) => s.setBackground({ type: 'color', value: '#123456' }),
  restoreDefaultBackground: (s) =>
    s.setBackground({ type: 'color', value: '#123456' }).then(() => s.restoreDefaultBackground()),
  setPartsTextureMode: (s) => s.setPartsTextureMode('over-main'),
  setView: (s) => s.setView({ position: new THREE.Vector3(3, 2, 1), target: new THREE.Vector3() }),
  showDefaultView: (s) => {
    s.getCameraActions()!.rotateLeft();
    s.showDefaultView();
  },
  fitCameraToModel: (s) => s.fitCameraToModel('a', 2),
  getCameraActions: (s) => s.getCameraActions()!.zoomIn(),
  dropOutdatedTexture: (s) => s.dropOutdatedTexture('a', '', '/main3'),
};

/** Methods that change nothing on screen by themselves, or are covered by their own tests below. */
const others = [
  'constructor',
  // Covered below.
  'init',
  'animate',
  'render',
  'draw',
  'requestFrame',
  'startAnimation',
  'stopAnimation',
  'setCallouts',
  'clearCallouts',
  'setCalloutSelected',
  'getStage',
  'dispose',
  'applyMaskToMainTexture',
  'focusArea',
  // Change nothing on screen.
  'getView',
  'signal',
  'waitForNextFrame',
  'computeAreaAnchors',
  'holdView',
  'framed',
  'placeModel',
  'loadModel',
  'holds',
  'showTexture',
  'partsAsIs',
  'loadPartsBlend',
  'areaFocusSettled',
  'getLastAreaFocus',
  'pictureSource',
  'getBackgroundSpec',
  'withSignal',
  'doneUnlessBusy',
  'getAuthHeaders',
  'runWithAction',
];

describe('a frame for every change', { timeout: 15_000 }, () => {
  it('every method of the scene is listed: a new one that changes the picture goes to the changes above', () => {
    const listed = [...Object.keys(changes), ...others];
    expect(Object.getOwnPropertyNames(ThreeJSScene.prototype).filter((name) => !listed.includes(name))).toEqual([]);
  });

  it('nothing is drawn and no frame waits while nothing changes', async () => {
    await shown();
    const frames = screen.frames;

    expect(waiting.size).toBe(0);
    expect(screen.frames).toBe(frames);
  });

  it.each(Object.entries(changes))('%s', async (_name, change) => {
    const { scene } = await shown();
    const before = screen.frames;

    await settled(change(scene));

    expect(screen.frames).toBeGreaterThan(before);
    const inside = scene as unknown as { scene: THREE.Scene; rig: { camera: THREE.Camera } };
    expect(screen.shows).toBe(picture(inside.scene, inside.rig.camera));
    expect(waiting.size).toBe(0);
  });

  it('an orbit gesture is drawn until its damping ends', async () => {
    const { scene, canvas } = await shown();
    const before = screen.frames;
    const { camera } = (scene as unknown as { rig: { camera: THREE.Camera } }).rig;
    canvas.setPointerCapture = vi.fn();
    canvas.releasePointerCapture = vi.fn();
    Object.defineProperty(canvas, 'clientHeight', { value: 600 });
    const pointer = (type: string, x: number) =>
      new PointerEvent(type, { clientX: x, clientY: 0, pointerId: 1, button: 0, pointerType: 'mouse' });

    canvas.dispatchEvent(pointer('pointerdown', 0));
    canvas.ownerDocument.dispatchEvent(pointer('pointermove', 100));
    canvas.ownerDocument.dispatchEvent(pointer('pointerup', 100));
    rest();

    // Damped: many frames from one move.
    expect(screen.frames - before).toBeGreaterThan(10);
    expect(screen.shows).toContain(JSON.stringify(camera.matrixWorld.elements));
  });

  it('after a drag nothing of the damped turn is left for a later frame', async () => {
    const { scene, canvas } = await shown();
    const { camera, controls } = (scene as unknown as { rig: CameraRig }).rig;
    canvas.setPointerCapture = vi.fn();
    canvas.releasePointerCapture = vi.fn();
    Object.defineProperty(canvas, 'clientHeight', { value: 600 });
    const pointer = (type: string, x: number) =>
      new PointerEvent(type, { clientX: x, clientY: 0, pointerId: 1, button: 0, pointerType: 'mouse' });

    canvas.dispatchEvent(pointer('pointerdown', 0));
    canvas.ownerDocument.dispatchEvent(pointer('pointermove', 100));
    canvas.ownerDocument.dispatchEvent(pointer('pointerup', 100));
    rest(200);

    const rested = camera!.position.clone();
    // What the next frame, for whatever reason, would move.
    controls!.update();
    expect(camera!.position.distanceTo(rested)).toBeLessThan(camera!.position.distanceTo(controls!.target) * 1e-5);
  });

  /** The camera `distance` from its target, the loop at rest; the canvas captures pressed pointers as a browser does. */
  async function zoomedIn(distance: number) {
    const { scene, canvas } = await shown();
    const captured = new Set<number>();
    canvas.setPointerCapture = (id) => void captured.add(id);
    canvas.releasePointerCapture = (id) => void captured.delete(id);
    canvas.hasPointerCapture = (id) => captured.has(id);
    Object.defineProperty(canvas, 'clientHeight', { value: 600 });
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    scene.setView({ position: new THREE.Vector3(0, 0, distance), target: new THREE.Vector3() });
    rest(200);
    const send = (type: string, x: number, init: PointerEventInit = {}) => {
      const values = { clientX: x, clientY: 0, pointerId: 1, pointerType: 'mouse', ...init };
      const event = new PointerEvent(type, values);
      // A finger is captured by what it touches, without being asked.
      if (type === 'pointerdown' && init.pointerType === 'touch') captured.add(event.pointerId);
      canvas.dispatchEvent(event);
      // The canvas of these tests is in no document: the event goes on to the listeners of the controls there.
      if (type === 'pointermove') canvas.ownerDocument.dispatchEvent(new PointerEvent(type, values));
    };
    const { camera } = (scene as unknown as { rig: CameraRig }).rig;
    return { send, camera: camera! };
  }

  it.each([0.1, 0.001])('a short pan of a camera %s from its target is drawn', async (distance) => {
    const { send, camera } = await zoomedIn(distance);
    const rested = camera.position.clone();
    const before = screen.frames;

    send('pointerdown', 0, { button: 2, buttons: 2 });
    send('pointermove', 5, { buttons: 2 });

    expect(camera.position.equals(rested)).toBe(false);
    rest(200);
    expect(screen.frames).toBeGreaterThan(before);
    expect(screen.shows).toContain(JSON.stringify(camera.position.toArray()).slice(1, -1));
  });

  it('a short drag of the second finger alone, deep in, is drawn', async () => {
    const { send, camera } = await zoomedIn(0.1);
    const finger = (type: string, pointerId: number, x: number, y = 0) =>
      send(type, x, { clientY: y, pointerId, pointerType: 'touch', buttons: 1 });
    finger('pointerdown', 1, 0);
    finger('pointerdown', 2, 50.5);
    rest(200);
    const rested = camera.position.clone();
    const before = screen.frames;

    // On a circle round the first finger: no zoom, only a small pan.
    finger('pointermove', 2, 49.5, 10);
    rest(200);

    expect(camera.position.equals(rested)).toBe(false);
    expect(screen.frames).toBeGreaterThan(before);
  });

  it('a pointer that was not pressed on the scene asks for nothing', async () => {
    const { send } = await zoomedIn(0.1);

    send('pointermove', 5);
    // Pressed on another element and dragged over the scene.
    send('pointermove', 10, { buttons: 1 });

    expect(waiting.size).toBe(0);
  });

  it('a switch takes the old model off the screen while the next one downloads', async () => {
    const { scene } = await shown();
    await settled(scene.loadModel('/b.obj', 'b', false, null));
    let arrive: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (arrive = resolve))),
    );
    const before = screen.frames;

    const showing = scene.showModelById('b');
    await new Promise((resolve) => setTimeout(resolve, 20));
    rest();

    expect(screen.frames).toBeGreaterThan(before);
    expect(JSON.parse(screen.shows)[1]).toEqual([]);
    arrive(new Response(OBJ));
    await settled(showing);
  });

  it('the areas texture over the main one and back, after the first time, is drawn', async () => {
    const { scene } = await shown();
    await settled(scene.switchOtherTexture('a', 'parts'));
    await settled(scene.setPartsTextureMode('over-main'));
    for (const mode of ['as-is', 'over-main'] as const) {
      const before = screen.frames;

      await settled(scene.setPartsTextureMode(mode));

      expect(screen.frames).toBeGreaterThan(before);
    }
  });

  it('the callouts follow a new size of the canvas', async () => {
    const { scene, canvas } = await shown();
    let width = 400;
    Object.defineProperty(canvas, 'clientWidth', { get: () => width });
    Object.defineProperty(canvas, 'clientHeight', { get: () => 300 });
    const onFrame = vi.fn();
    const anchor = {
      key: 'k',
      point: [0, 0, 0],
      normal: [0, 0, 1],
      surfaceNormal: [0, 0, 1],
      surface: 1,
      triangles: 1,
    };
    // The pass answers between two frames, so they are run one by one.
    const answered = async () => {
      for (let i = 0; waiting.size && i < 100; i++) {
        rest1();
        await Promise.resolve();
      }
      expect(waiting.size).toBe(0);
    };
    await scene.setCallouts('a', [anchor as never], onFrame);
    await answered();
    width = 200;

    window.dispatchEvent(new Event('resize'));
    await answered();

    expect(onFrame.mock.calls.at(-1)![0]).toMatchObject({ width: 200 });
  });

  it('a scene folded away and back sends its callouts again', async () => {
    const { scene, canvas } = await shown();
    let size = { width: 400, height: 300 };
    Object.defineProperty(canvas, 'clientWidth', { get: () => size.width });
    Object.defineProperty(canvas, 'clientHeight', { get: () => size.height });
    const onFrame = vi.fn();
    const anchor = {
      key: 'k',
      point: [0, 0, 0],
      normal: [0, 0, 1],
      surfaceNormal: [0, 0, 1],
      surface: 1,
      triangles: 1,
    };
    // The pass answers between two frames, so they are run one by one.
    const answered = async () => {
      for (let i = 0; waiting.size && i < 100; i++) {
        rest1();
        await Promise.resolve();
      }
      expect(waiting.size).toBe(0);
    };
    await scene.setCallouts('a', [anchor as never], onFrame);
    await answered();

    for (const next of [
      { width: 0, height: 0 },
      { width: 400, height: 300 },
    ]) {
      size = next;
      window.dispatchEvent(new Event('resize'));
      await answered();
    }

    expect(onFrame.mock.calls.at(-1)![0]).toMatchObject({ width: 400, items: [{ key: 'k' }] });
  });

  it('a flight is drawn until the camera arrives', async () => {
    const { scene } = await shown();
    const before = screen.frames;

    await settled(scene.fitCameraToModel('a', 3));

    // 1.5 s of flight at 16 ms a frame.
    expect(screen.frames - before).toBeGreaterThan(80);
    expect(waiting.size).toBe(0);
  });

  it('a flight to an area whose focus comes after the loop has come to rest is flown', async () => {
    const { scene } = await shown();
    let answer: (focus: AreaFocus) => void = () => undefined;
    // The worker answers with the highlight first and the focus later; on a slow machine much later.
    vi.spyOn(TextureManager.prototype, 'applyMaskToMainTexture').mockImplementation(async (model) => ({
      model,
      lastSelectedTextureId: 'parts',
      focus: new Promise<AreaFocus>((resolve) => (answer = resolve)),
    }));
    await settled(scene.applyMaskToMainTexture('a', 'parts', '#ff0000'));
    expect(waiting.size).toBe(0);
    performance.clearMarks(AREA_FOCUSED_MARK);
    const before = screen.frames;

    answer({
      target: [0, 0, 0],
      look: [0, 0, 0],
      framing: { modelRadius: 1, depth: 0, window: 0.5, compact: 0, reach: [] },
      normal: [0, 0, 1],
      direction: [0, 0, 1],
      distance: 2,
      position: [0, 0, 2],
      radius: 0.5,
      parts: 1,
      triangles: 1,
      occluded: false,
      occlusion: 0,
      occluders: [],
    });
    await settled(scene.areaFocusSettled());

    expect(screen.frames - before).toBeGreaterThan(80);
    expect(performance.getEntriesByName(AREA_FOCUSED_MARK)).toHaveLength(1);
    expect(scene.getView()!.position.distanceTo(new THREE.Vector3(0, 0, 2))).toBeCloseTo(0, 6);
  });

  it('a lost context that comes back is drawn again', async () => {
    const { canvas } = await shown();
    const before = screen.frames;

    canvas.dispatchEvent(new Event('webglcontextrestored'));
    rest();

    expect(screen.frames).toBeGreaterThan(before);
  });

  it('a resize is drawn', async () => {
    await shown();
    const before = screen.frames;

    window.dispatchEvent(new Event('resize'));
    rest();

    expect(screen.frames).toBeGreaterThan(before);
    expect(waiting.size).toBe(0);
  });

  it('nothing is asked for after dispose', async () => {
    const { scene, canvas } = await shown();

    scene.dispose();
    canvas.dispatchEvent(new Event('webglcontextrestored'));

    expect(waiting.size).toBe(0);
  });

  it('the landing stage draws every frame until it is paused (self-turning, labels)', async () => {
    const { scene } = await shown({ createStage: createStageControl });
    const stage = scene.getStage()!;
    expect(() => rest(20)).toThrow('does not come to rest');

    stage.setPaused(true);
    await settled(scene.switchToMainTexture('a'));

    expect(waiting.size).toBe(0);
  });
});
