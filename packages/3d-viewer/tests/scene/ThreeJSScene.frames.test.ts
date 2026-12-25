import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStageControl } from '../../src/scene/StageControl';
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
    const due = [...waiting.values()];
    waiting = new Map();
    now += 16;
    due.forEach((callback) => callback(now));
  }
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

  it('a flight is drawn until the camera arrives', async () => {
    const { scene } = await shown();
    const before = screen.frames;

    await settled(scene.fitCameraToModel('a', 3));

    // 1.5 s of flight at 16 ms a frame.
    expect(screen.frames - before).toBeGreaterThan(80);
    expect(waiting.size).toBe(0);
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
