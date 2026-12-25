import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { AreaAnchor } from '../../src/scene/areaAnchors';
import { AreaIdPass, type AreaIdResult } from '../../src/scene/AreaIdPass';
import { decodeAreaIdImage, visibleRegions } from '../../src/scene/areaRegions';
import { CalloutController, type CalloutDeps } from '../../src/scene/CalloutController';
import type { CalloutFrame } from '../../src/scene/CalloutTracker';
import { Model } from '../../src/scene/Model';
import { AREA_ID_FIXTURE, fixtureRgba } from '../areaIdFixture';

const anchor = (key: string, point: [number, number, number] = [0, 0, 0.5], texture?: string): AreaAnchor => ({
  key,
  point,
  normal: [0, 0, 1],
  surfaceNormal: [0, 0, 1],
  surface: 1,
  triangles: 1,
  ...(texture ? { texture } : {}),
});

const runtime = () => import('../../src/scene/calloutRuntime');

/** A controller with a camera looking at the origin, a 400 × 300 canvas and the model `model-1` on screen. */
function createController(load: CalloutDeps['load'] = runtime) {
  const model = new Model('model-1', '/model.glb');
  model.modelLoader = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  const camera = new THREE.PerspectiveCamera(50, 4 / 3);
  camera.position.set(0, 0, 5);
  const renderer = { domElement: { clientWidth: 400, clientHeight: 300 } } as unknown as THREE.WebGLRenderer;
  const textures = {
    areaIndex: vi.fn(() => ({ data: new Uint8Array(1), width: 1, height: 1, channels: 1 as const, keys: ['a'] })),
    computeAreaAnchors: vi.fn(async (..._args: unknown[]) => [anchor('a')]),
    hexToRgb: vi.fn((hex: string) => ({ r: Number.parseInt(hex.slice(1, 3), 16), g: 0, b: 0 })),
  };
  const linked = new AbortController().signal;
  const deps = {
    camera: vi.fn((): THREE.PerspectiveCamera | null => camera),
    renderer: vi.fn((): THREE.WebGLRenderer | null => renderer),
    model: vi.fn((): Model | null => model),
    findModel: vi.fn((id: string): Model | null => (id === 'model-1' ? model : null)),
    textures: () => textures as never,
    withSignal: vi.fn(
      <T>(_signal: AbortSignal | undefined, operation: (signal: AbortSignal) => Promise<T>): Promise<T> =>
        operation(linked),
    ),
    start: vi.fn(),
    load: vi.fn(load),
  };
  const callouts = new CalloutController(deps as unknown as CalloutDeps);
  return { callouts, deps, textures, model, camera, linked };
}

const items = (onFrame: ReturnType<typeof vi.fn>) => (onFrame.mock.calls.at(-1)![0] as CalloutFrame).items;

/** The camera rests and the area-ID pass runs (a macrotask: its answer is asynchronous). */
async function rest(callouts: CalloutController, clock: { now: number }) {
  callouts.update();
  clock.now += 1000;
  callouts.update();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function fakeClock() {
  const clock = { now: 0 };
  vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
  return clock;
}

function fixtureResult(): AreaIdResult {
  // The fixture image (tests/areaIdFixture.ts) for a canvas of its size: of A–E only B is not a sliver.
  const fixtureCamera = new THREE.PerspectiveCamera(50, 40 / 25, 1, 11);
  fixtureCamera.position.set(0, 0, 6);
  fixtureCamera.updateMatrixWorld();
  const { rgba, width, height } = fixtureRgba(AREA_ID_FIXTURE, () => 0.5);
  const image = decodeAreaIdImage(rgba, width, height);
  return {
    width,
    height,
    cssWidth: width,
    cssHeight: height,
    camera: {
      projectionInverse: fixtureCamera.projectionMatrixInverse.elements,
      matrixWorld: fixtureCamera.matrixWorld.elements,
      near: 1,
      far: 11,
    },
    layers: [{ keys: ['a', 'b', 'c', 'd', 'e'], image, regions: visibleRegions(image) }],
    timings: { draw: 0, read: 0, analyse: 0 },
  };
}

describe('#286 the tracking of the callouts', () => {
  it('reports the visible dots of the anchors for the model on screen, when the camera changed', async () => {
    const { callouts, deps, camera } = createController();
    const onFrame = vi.fn();
    await callouts.track('model-1', [anchor('a')], onFrame);
    expect(deps.start).toHaveBeenCalledTimes(1);
    callouts.update();
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(onFrame.mock.calls[0]![0]).toMatchObject({ width: 400, height: 300, items: [{ key: 'a' }] });
    callouts.update();
    expect(onFrame).toHaveBeenCalledTimes(1);
    camera.position.set(1, 0, 5);
    camera.lookAt(0.2, 0, 0);
    callouts.update();
    expect(onFrame).toHaveBeenCalledTimes(2);
  });

  it('tracks nothing while there is no camera or renderer, and loads no code', async () => {
    const { callouts, deps } = createController();
    deps.camera.mockReturnValueOnce(null);
    await callouts.track('model-1', [anchor('a')], vi.fn());
    deps.renderer.mockReturnValueOnce(null);
    await callouts.track('model-1', [anchor('a')], vi.fn());
    expect(deps.load).not.toHaveBeenCalled();
    expect(deps.start).not.toHaveBeenCalled();
  });

  it("#453: the callouts' code loads once; a tracking replaced or cleared while it loads never starts", async () => {
    let arrive: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    const { callouts, deps } = createController(() => arrived.then(runtime));
    const first = vi.fn();
    const second = vi.fn();
    const cleared = vi.fn();
    const a = callouts.track('model-1', [anchor('a')], first);
    const b = callouts.track('model-1', [anchor('b')], second);
    callouts.update(); // nothing is tracked yet
    arrive();
    await Promise.all([a, b]);
    callouts.update();
    expect(first).not.toHaveBeenCalled();
    expect(items(second)).toMatchObject([{ key: 'b' }]);
    expect(deps.load).toHaveBeenCalledTimes(1);
    expect(deps.start).toHaveBeenCalledTimes(1);
    // Cleared before the code was there: nothing starts, the earlier tracking is gone too.
    const c = callouts.track('model-1', [anchor('c')], cleared);
    callouts.clear();
    await c;
    second.mockClear();
    callouts.update();
    expect(cleared).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
  });

  it('a model left while the code loads: the tracking starts and shows nothing until the model is back', async () => {
    const { callouts, deps, model } = createController();
    const onFrame = vi.fn();
    const tracking = callouts.track('model-1', [anchor('a')], onFrame);
    deps.model.mockReturnValue(null);
    await tracking;
    callouts.update();
    expect(items(onFrame)).toEqual([]);
    deps.model.mockReturnValue(model);
    callouts.update();
    expect(items(onFrame)).toMatchObject([{ key: 'a' }]);
  });

  it('dispose while the code loads: nothing starts, then or later', async () => {
    const { callouts, deps } = createController();
    const onFrame = vi.fn();
    const tracking = callouts.track('model-1', [anchor('a')], onFrame);
    callouts.dispose();
    await tracking;
    await callouts.track('model-1', [anchor('a')], onFrame);
    callouts.update();
    expect(onFrame).not.toHaveBeenCalled();
    expect(deps.start).not.toHaveBeenCalled();
  });

  it('code that could not be loaded is said, and asked for again by the next request', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { callouts, deps } = createController();
    deps.load.mockRejectedValueOnce(new Error('offline'));
    await callouts.track('model-1', [anchor('a')], vi.fn());
    expect(warn).toHaveBeenCalledWith('Area callouts: their code could not be loaded:', expect.any(Error));
    expect(deps.start).not.toHaveBeenCalled();
    await callouts.track('model-1', [anchor('a')], vi.fn());
    expect(deps.load).toHaveBeenCalledTimes(2);
    expect(deps.start).toHaveBeenCalledTimes(1);
  });

  it('callouts of another model than the one on screen show nothing; clearing and dispose stop them', async () => {
    const { callouts } = createController();
    const other = vi.fn();
    await callouts.track('model-2', [anchor('a')], other);
    callouts.update();
    expect(items(other)).toEqual([]);

    const onFrame = vi.fn();
    await callouts.track('model-1', [anchor('a')], onFrame);
    callouts.update();
    expect(items(onFrame)).toHaveLength(1);
    callouts.clear();
    expect(items(onFrame)).toEqual([]);
    const calls = onFrame.mock.calls.length;
    callouts.update();
    expect(onFrame.mock.calls.length).toBe(calls);

    await callouts.track('model-1', [anchor('a')], onFrame);
    callouts.dispose();
    callouts.update();
    expect(onFrame.mock.calls.length).toBe(calls);
  });

  it('the selected area comes first, also when selected before the tracking', async () => {
    const { callouts } = createController();
    const onFrame = vi.fn();
    const two = [anchor('a'), anchor('b', [0.1, 0, 0.5])];
    callouts.select('b');
    await callouts.track('model-1', two, onFrame);
    callouts.update();
    expect(items(onFrame)[0]!.key).toBe('b');
    callouts.select('a');
    callouts.update();
    expect(items(onFrame)[0]!.key).toBe('a');
  });
});

describe('#453 the area-ID pass of the callouts', () => {
  it("is made at rest from the anchors' textures and disposed with the callouts (no GPU leak)", async () => {
    const clock = fakeClock();
    const { callouts, textures, model } = createController();
    const run = vi.spyOn(AreaIdPass.prototype, 'run').mockResolvedValue(null);
    const dispose = vi.spyOn(AreaIdPass.prototype, 'dispose');
    const masked = [anchor('a', [0, 0, 0.5], 'mask')];
    await callouts.track('model-1', masked, vi.fn());
    await rest(callouts, clock);
    expect(textures.areaIndex).toHaveBeenCalledWith(model, 'mask');
    expect(run).toHaveBeenCalledTimes(1);
    callouts.clear();
    expect(dispose).toHaveBeenCalledTimes(1);
    // Replaced by a new tracking, and on leaving.
    await callouts.track('model-1', masked, vi.fn());
    await rest(callouts, clock);
    await callouts.track('model-1', masked, vi.fn());
    expect(dispose).toHaveBeenCalledTimes(2);
    await rest(callouts, clock);
    callouts.dispose();
    expect(dispose).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['dispose', (c: CalloutController) => Promise.resolve(c.dispose())],
    ['a new tracking', (c: CalloutController) => c.track('model-1', [anchor('a')], vi.fn())],
  ])('a pass still running at %s answers to nobody: no frame goes out', async (_name, end) => {
    const clock = fakeClock();
    const { callouts } = createController();
    let answer: (result: AreaIdResult) => void = () => undefined;
    const run = vi
      .spyOn(AreaIdPass.prototype, 'run')
      .mockReturnValue(new Promise<AreaIdResult>((resolve) => (answer = resolve)));
    const onFrame = vi.fn();
    await callouts.track('model-1', [anchor('b', [0, 0, 0.5], 'mask')], onFrame);
    await rest(callouts, clock);
    expect(run).toHaveBeenCalledTimes(1);
    await end(callouts);
    const frames = onFrame.mock.calls.length;
    answer(fixtureResult());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onFrame.mock.calls.length).toBe(frames);
  });

  it('one pass serves every rest of a tracking', async () => {
    const clock = fakeClock();
    const { callouts, camera } = createController();
    const run = vi.spyOn(AreaIdPass.prototype, 'run').mockResolvedValue(null);
    const setLayers = vi.spyOn(AreaIdPass.prototype, 'setLayers');
    const dispose = vi.spyOn(AreaIdPass.prototype, 'dispose');
    await callouts.track('model-1', [anchor('a', [0, 0, 0.5], 'mask')], vi.fn());
    await rest(callouts, clock);
    camera.position.set(1, 0, 5);
    camera.lookAt(0, 0, 0);
    await rest(callouts, clock);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.contexts[1]).toBe(run.mock.contexts[0]);
    expect(setLayers).toHaveBeenCalledTimes(1);
    callouts.clear();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('is not made for anchors without an area-index image (none built yet)', async () => {
    const clock = fakeClock();
    const { callouts, textures } = createController();
    textures.areaIndex.mockReturnValue(null as never);
    const run = vi.spyOn(AreaIdPass.prototype, 'run');
    await callouts.track('model-1', [anchor('a')], vi.fn());
    await rest(callouts, clock);
    expect(run).not.toHaveBeenCalled();
  });

  it('the selected area keeps its label when it shows only as a sliver; other slivers lose theirs', async () => {
    const clock = fakeClock();
    const { callouts } = createController();
    vi.spyOn(AreaIdPass.prototype, 'run').mockResolvedValue(fixtureResult());
    const onFrame = vi.fn();
    callouts.select('d');
    await callouts.track(
      'model-1',
      ['a', 'b', 'c', 'd', 'e'].map((key) => anchor(key, [0, 0, 0.5], 'mask')),
      onFrame,
    );
    await rest(callouts, clock);
    expect(
      items(onFrame)
        .map((item) => item.key)
        .sort(),
    ).toEqual(['b', 'd']);
  });

  it('answers nothing for callouts of a model that is not the one shown', async () => {
    const clock = fakeClock();
    const { callouts, textures } = createController();
    const run = vi.spyOn(AreaIdPass.prototype, 'run').mockResolvedValue(null);
    await callouts.track('model-2', [anchor('a', [0, 0, 0.5], 'mask')], vi.fn());
    await rest(callouts, clock);
    expect(run).not.toHaveBeenCalled();
    expect(textures.areaIndex).not.toHaveBeenCalled();
  });
});

describe('#286 the anchors of the callouts', () => {
  it('come from the textures with RGB colours, the code loading meanwhile; unknown model: null', async () => {
    const { callouts, deps, textures, model, linked } = createController();
    const own = new AbortController().signal;
    const result = await callouts.computeAnchors('model-1', 'mask', [{ key: 'a', color: '#ff0000' }], own);
    expect(result).toHaveLength(1);
    expect(deps.withSignal).toHaveBeenCalledWith(own, expect.any(Function));
    expect(textures.computeAreaAnchors).toHaveBeenCalledWith(
      model,
      'mask',
      [{ key: 'a', color: { r: 255, g: 0, b: 0 } }],
      linked,
    );
    expect(deps.load).toHaveBeenCalledTimes(1);
    expect(await callouts.computeAnchors('missing', 'mask', [])).toBeNull();
    callouts.dispose();
    expect(await callouts.computeAnchors('model-1', 'mask', [])).toBeNull();
    expect(textures.computeAreaAnchors).toHaveBeenCalledTimes(1);
  });
});

it('another selected area asks for frames: its label may move', async () => {
  const { callouts, deps } = createController();
  await callouts.track('model-1', [anchor('a'), anchor('b')], vi.fn());
  deps.start.mockClear();

  callouts.select('b');

  expect(deps.start).toHaveBeenCalledTimes(1);
});
