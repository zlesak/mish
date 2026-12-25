import * as THREE from 'three';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CameraRig } from '../../src/scene/CameraRig';
import { ThreeJSScene } from '../../src/scene/ThreeJSScene';

// The camera from the loading of a model to the keys and buttons: the real scene, controls and loader, no WebGL.

vi.mock('../../src/scene/SceneSetup', async (importOriginal) => {
  const { SceneSetup } = await importOriginal<typeof import('../../src/scene/SceneSetup')>();
  return {
    SceneSetup: {
      ...SceneSetup,
      createRenderer: (canvas: HTMLCanvasElement) => ({
        render: vi.fn(),
        setPixelRatio: vi.fn(),
        setSize: vi.fn(),
        setAnimationLoop: vi.fn(),
        dispose: vi.fn(),
        domElement: canvas,
      }),
    },
  };
});

/** A long box as OBJ, its middle at `centre`, far from the origin of the file. */
function box(centre: readonly [number, number, number]): string {
  const [cx, cy, cz] = centre.map((c) => c * size) as [number, number, number];
  const [x, y, z] = [2 * size, 0.4 * size, 0.4 * size];
  const corners = [-1, 1].flatMap((sx) =>
    [-1, 1].flatMap((sy) => [-1, 1].map((sz) => `v ${cx + sx * x} ${cy + sy * y} ${cz + sz * z}`)),
  );
  const faces = ['1 2 4 3', '5 7 8 6', '1 5 6 2', '3 4 8 7', '1 3 7 5', '2 6 8 4'];
  return [...corners, ...faces.map((face) => `f ${face}`)].join('\n');
}

const FIRST = [0, 0.15, -4.4] as const;
const SECOND = [6, -3, 2] as const;
/** The scale of the files: the box is 4 × 0.8 × 0.8 of these. */
let size = 1;

async function openScene() {
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  const scene = new ThreeJSScene({});
  await scene.init(canvas);
  await scene.loadModel('/first.obj', 'first', true, null);
  await scene.loadModel('/second.obj', 'second', false, null);
  return { scene, canvas };
}

/** Shows `modelId` and runs the frames until it is in the scene. */
async function show(scene: ThreeJSScene, modelId: string) {
  let done = false;
  const shown = scene.showModelById(modelId).then(() => (done = true));
  for (let i = 0; i < 100 && !done; i++) await vi.advanceTimersByTimeAsync(16);
  await shown;
}

const land = () => vi.advanceTimersByTimeAsync(2000);

function expectAround(scene: ThreeJSScene, centre: readonly [number, number, number]) {
  const { position, target } = scene.getView()!;
  expect(target.distanceTo(new THREE.Vector3(...centre)) / size).toBeLessThan(1e-6);
  return position.distanceTo(target);
}

// The OBJ loader is a chunk of its own: loaded once, outside the faked timers.
beforeAll(() => import('../../src/onDemand'));

beforeEach(() => {
  size = 1;
  vi.useFakeTimers();
  vi.stubGlobal('fetch', async (url: string) => new Response(box(url.includes('second') ? SECOND : FIRST)));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** The distance from which the whole box fits a 45° view of the given aspect, with the fit's margin of 1.2. */
function fitted(scale: number, aspect: number) {
  const radius = Math.max(0.01, scale * Math.hypot(2, 0.4, 0.4));
  const half = Math.min(Math.PI / 4, 2 * Math.atan(Math.tan(Math.PI / 8) * aspect)) / 2;
  return (radius / Math.sin(half)) * 1.2;
}

describe('a newly added model stands in the middle and at the fitted distance at once (#835)', () => {
  const inputs = {
    'an arrow key': (_: ThreeJSScene, canvas: HTMLCanvasElement) =>
      canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', cancelable: true })),
    'a turning button': (scene: ThreeJSScene) => scene.getCameraActions()!.rotateLeft(),
  };

  describe.each(Object.entries(inputs))('turned by %s as soon as it appears', (_, turn) => {
    it('keeps its middle and distance, also after many turns', async () => {
      const { scene, canvas } = await openScene();
      await show(scene, 'first');
      const distance = expectAround(scene, FIRST);
      for (let i = 0; i < 12; i++) turn(scene, canvas);
      expect(expectAround(scene, FIRST)).toBeCloseTo(distance, 6);
      await land();
      expect(expectAround(scene, FIRST)).toBeCloseTo(distance, 6);
      scene.dispose();
    });
  });

  it('nothing moves after the model appeared, the next one likewise', async () => {
    const { scene } = await openScene();
    for (const [modelId, centre] of [
      ['first', FIRST],
      ['second', SECOND],
    ] as const) {
      await show(scene, modelId);
      const seen = scene.getView()!;
      expectAround(scene, centre);
      await land();
      expect(scene.getView()!.position.distanceTo(seen.position)).toBeLessThan(1e-6);
    }
    scene.dispose();
  });

  it('what a pan has still to give does not move the next model off the middle', async () => {
    const { scene } = await openScene();
    await show(scene, 'first');
    (scene as unknown as { rig: CameraRig }).rig.controls!.pan(200, 120);
    await show(scene, 'second');
    await land();
    expectAround(scene, SECOND);
    scene.dispose();
  });

  it.each([
    ['in millimetres', 100],
    ['0.01 units long', 0.0025],
  ])('a model %s is in view and within the limits', async (_, scale) => {
    size = scale;
    const { scene } = await openScene();
    await show(scene, 'first');
    const distance = expectAround(scene, FIRST.map((c) => c * scale) as [number, number, number]);
    const { camera, controls } = (scene as unknown as { rig: CameraRig }).rig;
    expect(distance / fitted(scale, camera!.aspect)).toBeCloseTo(1, 6);
    expect(distance).toBeGreaterThanOrEqual(controls!.minDistance);
    expect(distance).toBeLessThanOrEqual(controls!.maxDistance);
    const radius = scale * Math.hypot(2, 0.4, 0.4);
    expect(camera!.near).toBeLessThan(distance - radius);
    expect(camera!.far).toBeGreaterThan(distance + radius);
    scene.dispose();
  });

  it('the default view after turning is around the middle too', async () => {
    const { scene } = await openScene();
    await show(scene, 'first');
    scene.getCameraActions()!.rotateUp();
    scene.getCameraActions()!.reset();
    await land();
    expectAround(scene, FIRST);
    scene.dispose();
  });
});
