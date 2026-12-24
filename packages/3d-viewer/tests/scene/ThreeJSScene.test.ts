import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AreaIdPass, type AreaIdResult } from '../../src/scene/AreaIdPass';
import { decodeAreaIdImage, visibleRegions } from '../../src/scene/areaRegions';
import { AREA_ID_FIXTURE, fixtureRgba } from '../areaIdFixture';
import { DEFAULT_VIEW_DIRECTION } from '../../src/scene/CameraActions';
import { Model } from '../../src/scene/Model';
import type { AreaFocus } from '../../src/scene/areaFocus';
import {
  AREA_FOCUSED_MARK,
  AREA_HIGHLIGHTED_MARK,
  MODEL_RENDERED_MARK,
  ThreeJSScene,
} from '../../src/scene/ThreeJSScene';
import { SceneSetup } from '../../src/scene/SceneSetup';
import type { SceneCallbacks } from '../../src/scene/types';

// Ported from the old ThreeJSScene.test.ts (11 tests). Vaadin's `$server` became SceneCallbacks, the GUIManager panel
// became the React ViewerControls (its camera actions are created by the scene), and background changes no longer
// travel through window events.

vi.mock('../../src/scene/ModelManager', () => ({
  ModelManager: class {
    setScene = vi.fn();
    getCurrentModel = vi.fn(() => null);
    findModel = vi.fn(() => null);
    showModelById = vi.fn();
    removeModel = vi.fn();
    removeFromList = vi.fn();
    forgetModel = vi.fn();
    clear = vi.fn();
    loadModel = vi.fn();
  },
}));

vi.mock('../../src/scene/EventManager', () => ({
  EventManager: class {
    createResizeHandler = vi.fn(() => vi.fn());
    registerResizeObserver = vi.fn(() => null);
    registerClickHandler = vi.fn();
    dispose = vi.fn();
  },
}));

vi.mock('../../src/scene/SceneSetup', () => ({
  SceneSetup: {
    createCamera: vi.fn(() => new THREE.PerspectiveCamera()),
    createScene: vi.fn(() => new THREE.Scene()),
    createRenderer: vi.fn(() => ({
      render: vi.fn(),
      setPixelRatio: vi.fn(),
      setAnimationLoop: vi.fn(),
      domElement: document.createElement('canvas'),
    })),
    createAmbientLight: vi.fn(() => new THREE.AmbientLight()),
    createControls: vi.fn(() => ({ target: new THREE.Vector3(), update: vi.fn() })),
    fitCameraToBox: vi.fn(() => ({ center: new THREE.Vector3(), targetPos: new THREE.Vector3(1, 1, 1), radius: 1 })),
  },
}));

/** A focus as the worker computes it: looking at `target` from `distance` along +z. */
function focusAt(target: [number, number, number], extra: Partial<AreaFocus> = {}): AreaFocus {
  const distance = extra.distance ?? 2;
  return {
    target,
    normal: [0, 0, 1],
    direction: [0, 0, 1],
    distance,
    position: [target[0], target[1], target[2] + distance],
    radius: 0.5,
    parts: 1,
    triangles: 10,
    occluded: false,
    occlusion: 0,
    occluders: [],
    ...extra,
  };
}

type Bag = Record<string, unknown>;
const internals = (scene: ThreeJSScene) => scene as unknown as Bag;
const field = <T>(scene: ThreeJSScene, key: string) => internals(scene)[key] as T;
const call = <T>(scene: ThreeJSScene, key: string, ...args: unknown[]) =>
  (internals(scene)[key] as (...a: unknown[]) => T).apply(scene, args);

function createSubject() {
  const host = {
    getToken: vi.fn(async (): Promise<string | null> => 'token-1'),
    onBusyChange: vi.fn((_description: string | null) => undefined),
    onProgress: vi.fn(),
    onModelRendered: vi.fn((_modelId: string) => undefined),
  } satisfies SceneCallbacks;
  const subject = new ThreeJSScene(host);
  const currentModel = new Model('model-1', '/model.glb');
  currentModel.modelLoader = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  currentModel.setMainTexture('/textures/main.png', new THREE.Texture());

  const modelManager = {
    getCurrentModel: vi.fn(() => currentModel),
    findModel: vi.fn((id: string): Model | null => (id === 'model-1' ? currentModel : null)),
    showModelById: vi.fn(async () => ({ model: currentModel, lastSelectedTextureId: null })),
    removeModel: vi.fn(),
    removeFromList: vi.fn(),
    forgetModel: vi.fn(),
    clear: vi.fn(),
    loadModel: vi.fn(),
  };
  const textureManager = {
    switchToMainTexture: vi.fn(async () => ({ model: currentModel, lastSelectedTextureId: null })),
    switchOtherTexture: vi.fn(async (_textureId: string) => ({ model: currentModel, lastSelectedTextureId: 'mask-1' })),
    addMainTexture: vi.fn(),
    removeMainTexture: vi.fn(async () => null),
    addOtherTexture: vi.fn(),
    removeOtherTexture: vi.fn(async () => null),
    applyMaskToMainTexture: vi.fn(
      async (
        ..._args: unknown[]
      ): Promise<{
        model: Model;
        lastSelectedTextureId: string;
        focus: Promise<AreaFocus | null> | null;
        correctFocus?: Promise<AreaFocus | null>;
      }> => ({
        model: currentModel,
        lastSelectedTextureId: 'mask-1',
        focus: null,
      }),
    ),
    loadTextureWithAuth: vi.fn(async () => new THREE.Texture()),
    cancelPendingFocus: vi.fn(),
  };
  const disposalManager = {
    disposeObject: vi.fn(),
    clearScene: vi.fn(),
    disposeRenderer: vi.fn(),
    disposeSceneMaterials: vi.fn(),
  };
  const eventManager = { dispose: vi.fn() };

  Object.assign(internals(subject), {
    camera: new THREE.PerspectiveCamera(),
    scene: new THREE.Scene(),
    renderer: {
      render: vi.fn(),
      setAnimationLoop: vi.fn(),
      setSize: vi.fn(),
      getSize: vi.fn((vec: THREE.Vector2) => vec.set(200, 120)),
      domElement: { toDataURL: vi.fn(() => 'data:image/png;base64,thumb') },
    },
    controls: { target: new THREE.Vector3(), update: vi.fn(), minDistance: 0.01, maxDistance: 100 },
    ambientLight: new THREE.AmbientLight(),
    modelManager,
    textureManager,
    disposalManager,
    eventManager,
    lastSelectedTextureId: 'mask-1',
  });
  field<THREE.Scene>(subject, 'scene').add(currentModel.modelLoader);

  return { subject, host, currentModel, modelManager, textureManager, disposalManager, eventManager };
}

describe('ThreeJSScene', () => {
  it('reuses current model when already displayed and recenters camera', async () => {
    const { subject, currentModel, textureManager } = createSubject();
    const fitCameraToModel = vi.spyOn(subject, 'fitCameraToModel').mockResolvedValue(undefined);

    const result = await subject.showModelById(currentModel.id);

    expect(textureManager.switchToMainTexture).toHaveBeenCalledWith(currentModel);
    expect(fitCameraToModel).toHaveBeenCalledWith(currentModel.id);
    expect(result).toEqual({ model: currentModel, lastSelectedTextureId: 'mask-1' });
  });

  it('a model without a main texture goes back to the look of its file', async () => {
    const { subject, currentModel, textureManager } = createSubject();
    currentModel.clearMainTexture();

    await subject.switchToMainTexture(currentModel.id);

    expect(textureManager.switchToMainTexture).toHaveBeenCalledWith(currentModel);
  });

  it('reloads model when ids match but current loader is missing', async () => {
    const { subject, currentModel, modelManager, textureManager } = createSubject();
    currentModel.modelLoader = null;
    const fitCameraToModel = vi.spyOn(subject, 'fitCameraToModel').mockResolvedValue(undefined);

    await subject.showModelById(currentModel.id);

    expect(modelManager.showModelById).toHaveBeenCalledWith(
      currentModel.id,
      expect.any(Function),
      { Authorization: 'Bearer token-1' },
      expect.any(Function),
      expect.any(AbortSignal),
      undefined, // no textures on their way
    );
    expect(textureManager.switchToMainTexture).not.toHaveBeenCalled();
    expect(fitCameraToModel).not.toHaveBeenCalledWith(currentModel.id);
  });

  it('reloads model when current loader exists but is detached from scene, then marks the first frame', async () => {
    const { subject, host, currentModel, modelManager, textureManager } = createSubject();
    const scene = field<THREE.Scene>(subject, 'scene');
    scene.remove(currentModel.modelLoader!);
    modelManager.showModelById.mockImplementation(async () => {
      scene.add(currentModel.modelLoader!);
      return { model: currentModel, lastSelectedTextureId: null };
    });
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    performance.clearMarks(MODEL_RENDERED_MARK);

    await subject.showModelById(currentModel.id);

    expect(modelManager.showModelById).toHaveBeenCalled();
    expect(textureManager.switchToMainTexture).not.toHaveBeenCalled();
    // New: perf mark for #20 (first display of the model, NFR "První zobrazení modelu").
    expect(performance.getEntriesByName(MODEL_RENDERED_MARK)).toHaveLength(1);
    expect(host.onModelRendered).toHaveBeenCalledWith('model-1');
  });

  it('delegates texture removal and mask fallbacks through public api', async () => {
    const { subject } = createSubject();
    const switchToMainTexture = vi.spyOn(subject, 'switchToMainTexture').mockResolvedValue(undefined);
    const switchOtherTexture = vi.spyOn(subject, 'switchOtherTexture').mockResolvedValue(undefined);

    await subject.removeOtherTexture('model-1', 'mask-1');
    await subject.applyMaskToMainTexture('model-1', null, null);

    expect(switchToMainTexture).toHaveBeenCalledWith('model-1');
    expect(switchOtherTexture).toHaveBeenCalledWith('model-1', 'mask-1');
  });

  it('marks a drawn area highlight, and only a drawn one (BUG 1: a failing worker left no trace but the error)', async () => {
    const { subject, textureManager } = createSubject();
    performance.clearMarks(AREA_HIGHLIGHTED_MARK);
    textureManager.applyMaskToMainTexture.mockRejectedValueOnce(new Error('Worker error'));
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000').catch(() => undefined);
    expect(performance.getEntriesByName(AREA_HIGHLIGHTED_MARK)).toHaveLength(0);

    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000');
    const marks = performance.getEntriesByName(AREA_HIGHLIGHTED_MARK) as PerformanceMark[];
    expect(marks.map((mark) => mark.detail)).toEqual([{ modelId: 'model-1', textureId: 'mask-1', color: '#ff0000' }]);
    performance.clearMarks(AREA_HIGHLIGHTED_MARK);
  });

  it('#280 sets a colour background and renders; an image or a cube map is rejected and loads nothing', async () => {
    const { subject, textureManager } = createSubject();
    const render = vi.spyOn(internals(subject) as { render: () => void }, 'render');
    const cubeTexture = new THREE.CubeTexture();
    vi.spyOn(THREE.CubeTextureLoader.prototype, 'setPath').mockReturnThis();
    vi.spyOn(THREE.CubeTextureLoader.prototype, 'load').mockReturnValue(cubeTexture);
    const scene = field<THREE.Scene>(subject, 'scene');

    await subject.setBackground({ type: 'color', value: '#112233' });
    const colour = scene.background;
    expect((colour as THREE.Color).getHexString()).toBe('112233');
    expect(subject.getBackgroundSpec()).toEqual({ type: 'color', value: '#112233' });

    // #280: the image background is gone (it never worked on the release: the picked file was a data: URL fetched
    // with the token, which the CSP's connect-src refuses). The cube map went earlier (DEVCR-V3 F2: <img> requests
    // carry no Authorization).
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await subject.setBackground({ type: 'image', value: '/images/background.png' } as never);
    await subject.setBackground({
      type: 'cube',
      value: { path: 'skybox/', files: ['px', 'nx', 'py', 'ny', 'pz', 'nz'] },
    } as never);
    expect(scene.background).toBe(colour);
    expect(subject.getBackgroundSpec()).toEqual({ type: 'color', value: '#112233' });
    expect(warn).toHaveBeenCalledWith('Invalid background spec', expect.objectContaining({ type: 'image' }));
    expect(warn).toHaveBeenCalledWith('Invalid background spec', expect.objectContaining({ type: 'cube' }));
    expect(textureManager.loadTextureWithAuth).not.toHaveBeenCalled();
    expect(THREE.CubeTextureLoader.prototype.load).not.toHaveBeenCalled();
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('restores the default background without loading anything', async () => {
    const { subject } = createSubject();
    const load = vi.spyOn(THREE.CubeTextureLoader.prototype, 'load');
    await subject.setBackground({ type: 'color', value: '#112233' });
    const render = vi.spyOn(internals(subject) as { render: () => void }, 'render');

    await subject.restoreDefaultBackground();

    expect(field<THREE.Scene>(subject, 'scene').background).toBeNull();
    expect(load).not.toHaveBeenCalled();
    expect(render).toHaveBeenCalledTimes(1);
    expect(subject.getBackgroundSpec()).toBeNull();
  });

  it('fits camera to model and disposes internal managers, listeners and downloads', async () => {
    const { subject, modelManager, disposalManager, eventManager } = createSubject();
    const resizeObserver = { disconnect: vi.fn() };
    const removeEventListener = vi.spyOn(window, 'removeEventListener');
    const keyboardUnbind = vi.fn();
    Object.assign(internals(subject), {
      resizeObserver,
      windowResizeHandler: vi.fn(),
      keyboardUnbind,
      animationId: 42,
      isAnimating: true,
    });
    vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => undefined);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 43);
    vi.mocked(SceneSetup.fitCameraToBox).mockReturnValue({
      radius: 0,
      center: new THREE.Vector3(1, 2, 3),
      targetPos: new THREE.Vector3(4, 5, 6),
    });

    await subject.fitCameraToModel('model-1');
    const animation = field<{ active: boolean; controlsTargetTarget: THREE.Vector3 }>(subject, 'cameraAnimation');
    expect(animation.active).toBe(true);
    expect(animation.controlsTargetTarget.toArray()).toEqual([1, 2, 3]);

    const signal = subject.signal;
    subject.dispose();

    expect(signal.aborted).toBe(true);
    expect(disposalManager.disposeRenderer).toHaveBeenCalledTimes(1);
    expect(disposalManager.disposeSceneMaterials).toHaveBeenCalledTimes(1);
    expect(resizeObserver.disconnect).toHaveBeenCalledTimes(1);
    expect(removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(keyboardUnbind).toHaveBeenCalledTimes(1);
    expect(eventManager.dispose).toHaveBeenCalledTimes(1);
    expect(modelManager.clear).toHaveBeenCalledTimes(1);
  });

  it('#268 a preset view fits the current model seen from that direction and flies there', async () => {
    const { subject } = createSubject();
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 7);
    vi.mocked(SceneSetup.fitCameraToBox).mockClear();
    vi.mocked(SceneSetup.fitCameraToBox).mockReturnValue({
      radius: 1,
      center: new THREE.Vector3(0, 0, 0),
      targetPos: new THREE.Vector3(0, 0, 5),
    });
    const direction = new THREE.Vector3(0, 0, 1);

    call(subject, 'viewModelFrom', direction);

    expect(SceneSetup.fitCameraToBox).toHaveBeenCalledWith(
      field(subject, 'camera'),
      field(subject, 'controls'),
      expect.any(THREE.Box3),
      1.2,
      direction,
    );
    const animation = field<{ active: boolean; targetPos: THREE.Vector3 }>(subject, 'cameraAnimation');
    expect(animation.active).toBe(true);
    expect(animation.targetPos.toArray()).toEqual([0, 0, 5]);
  });

  it('#268 a preset flight orbits around the model (front → back passes beside it, not through it)', () => {
    const { subject } = createSubject();
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 7);
    vi.mocked(SceneSetup.fitCameraToBox).mockReturnValue({
      radius: 1,
      center: new THREE.Vector3(0, 0, 0),
      targetPos: new THREE.Vector3(0, 0, -5),
    });
    const camera = field<THREE.PerspectiveCamera>(subject, 'camera');
    camera.position.set(0, 0, 5);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    call(subject, 'viewModelFrom', new THREE.Vector3(0, 0, -1));

    now.mockReturnValue(1_000 + 750); // half-way (the eased progress is 0.5 there too)
    call(subject, 'animate');
    expect(camera.position.length()).toBeCloseTo(5, 6);
    now.mockReturnValue(1_000 + 1_500);
    call(subject, 'animate');
    expect(camera.position.distanceTo(new THREE.Vector3(0, 0, -5))).toBeLessThan(1e-9);
  });

  it('#295 quietErrors reaches the model and texture managers (failed downloads and parses log at debug level); default is loud', () => {
    const quiet = new ThreeJSScene({ quietErrors: true });
    expect(field<{ quiet: boolean }>(quiet, 'textureManager').quiet).toBe(true);
    expect(field<{ quiet: boolean }>(quiet, 'modelManager').quiet).toBe(true);
    const loud = new ThreeJSScene({});
    expect(field<{ quiet: boolean }>(loud, 'textureManager').quiet).toBe(false);
    expect(field<{ quiet: boolean }>(loud, 'modelManager').quiet).toBe(false);
  });

  it('#295 the controls get the seconds since the previous frame (none for the first), capped, and a pause starts over', () => {
    const { subject } = createSubject();
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 7);
    const controls = field<{ update: ReturnType<typeof vi.fn> }>(subject, 'controls');
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    controls.update.mockClear();
    call(subject, 'startAnimation'); // the first frame
    clock.mockReturnValue(1_000 + 1000 / 120);
    call(subject, 'animate');
    clock.mockReturnValue(1_000 + 1000 / 120 + 1000 / 60);
    call(subject, 'animate');
    clock.mockReturnValue(60_000); // a stalled tab
    call(subject, 'animate');
    expect(controls.update.mock.calls.map(([delta]) => delta)).toEqual([
      undefined,
      expect.closeTo(1 / 120, 6),
      expect.closeTo(1 / 60, 6),
      0.1,
    ]);
    call(subject, 'stopAnimation');
    call(subject, 'startAnimation');
    expect(controls.update.mock.calls.at(-1)![0]).toBeUndefined();
  });

  it('#268 other flights (model load, area) keep the straight line', () => {
    const { subject } = createSubject();
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 7);
    const camera = field<THREE.PerspectiveCamera>(subject, 'camera');
    camera.position.set(0, 0, 5);
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    call(subject, 'startCameraAnimation', new THREE.Vector3(0, 0, -5), new THREE.Vector3(0, 0, 0));
    Object.assign(internals(subject), { isAnimating: true });
    now.mockReturnValue(1_750);
    call(subject, 'animate');
    expect(camera.position.length()).toBeCloseTo(0, 6);
  });

  it('#268 tells the camera steps the size of the current model (bounding sphere), none without a model', () => {
    const { subject, modelManager } = createSubject();
    // The 1 × 1 × 1 box of the subject: half its diagonal.
    expect(call<number | null>(subject, 'modelRadius')).toBeCloseTo(Math.sqrt(3) / 2, 6);
    modelManager.getCurrentModel.mockReturnValue(null as never);
    expect(call<number | null>(subject, 'modelRadius')).toBeNull();
  });

  it('creates nothing when it is initialised after dispose (#528)', async () => {
    const onBusyChange = vi.fn();
    const subject = new ThreeJSScene({ onBusyChange });
    const animationFrame = vi.spyOn(globalThis, 'requestAnimationFrame');
    vi.mocked(SceneSetup.createRenderer).mockClear();

    subject.dispose();
    await subject.init(document.createElement('canvas'));

    expect(SceneSetup.createRenderer).not.toHaveBeenCalled();
    expect(animationFrame).not.toHaveBeenCalled();
    expect(onBusyChange).not.toHaveBeenCalled();
  });

  it('creates nothing when the host disposes it as init reports busy (#528)', async () => {
    const subject: ThreeJSScene = new ThreeJSScene({
      onBusyChange: (description) => {
        if (description === 'init') subject.dispose();
      },
    });
    const animationFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);
    vi.mocked(SceneSetup.createRenderer).mockClear();

    await subject.init(document.createElement('canvas'));

    expect(SceneSetup.createRenderer).not.toHaveBeenCalled();
    expect(animationFrame).not.toHaveBeenCalled();
  });

  it('adds no click handler when the host disposes it from the first frame (#528)', async () => {
    const onCameraTurn = vi.fn(() => subject.dispose());
    const subject: ThreeJSScene = new ThreeJSScene({ onCameraTurn });
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);

    await subject.init(document.createElement('canvas'));

    expect(onCameraTurn).toHaveBeenCalledTimes(1);
    expect(field<boolean>(subject, 'isAnimating')).toBe(false);
    expect(
      field<{ registerClickHandler: ReturnType<typeof vi.fn> }>(subject, 'eventManager').registerClickHandler,
    ).not.toHaveBeenCalled();
  });

  it('leaves no listener on the document or the canvas, also when disposed twice (#528)', async () => {
    const actual = await vi.importActual<typeof import('../../src/scene/SceneSetup')>('../../src/scene/SceneSetup');
    vi.mocked(SceneSetup.createControls).mockImplementationOnce(actual.SceneSetup.createControls);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);
    const canvas = document.createElement('canvas');
    const left = [canvas, document].map((target) => {
      const listeners = new Map<unknown, string>();
      const add = target.addEventListener.bind(target);
      const remove = target.removeEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation((type: string, listener, options) => {
        listeners.set(listener, type);
        add(type, listener, options);
      });
      vi.spyOn(target, 'removeEventListener').mockImplementation((type: string, listener, options) => {
        if (listeners.get(listener) === type) listeners.delete(listener);
        remove(type, listener, options);
      });
      return listeners;
    });
    const subject = new ThreeJSScene();

    await subject.init(canvas);
    expect(left.map((listeners) => listeners.size > 0)).toEqual([true, true]);
    subject.dispose();
    subject.dispose();

    expect(left.map((listeners) => [...listeners.values()])).toEqual([[], []]);
  });

  it('starts nothing after a dispose that follows init in the same task, with a background waiting (#528)', async () => {
    const subject = new ThreeJSScene();
    const animationFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);
    await subject.setBackground({ type: 'color', value: '#123456' });

    const running = subject.init(document.createElement('canvas'));
    subject.dispose();
    const framesAtDispose = animationFrame.mock.calls.length;
    await running;

    expect(animationFrame).toHaveBeenCalledTimes(framesAtDispose);
    expect(field<boolean>(subject, 'isAnimating')).toBe(false);
    const events = field<{ registerClickHandler: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn> }>(
      subject,
      'eventManager',
    );
    expect(events.registerClickHandler.mock.invocationCallOrder[0]).toBeLessThan(
      events.dispose.mock.invocationCallOrder[0]!,
    );
  });

  it('initializes scene subsystems, registers handlers, binds the keyboard and starts animation', async () => {
    const subject = new ThreeJSScene({ onBusyChange: vi.fn() });
    const addEventListener = vi.spyOn(window, 'addEventListener');
    const removeEventListener = vi.spyOn(window, 'removeEventListener');
    const requestAnimationFrame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 101);
    const element = document.createElement('canvas');
    Object.assign(internals(subject), { windowResizeHandler: vi.fn() });

    await subject.init(element);

    const eventManager = field<{ registerClickHandler: ReturnType<typeof vi.fn> }>(subject, 'eventManager');
    expect(SceneSetup.createCamera).toHaveBeenCalled();
    expect(SceneSetup.createScene).toHaveBeenCalled();
    expect(SceneSetup.createRenderer).toHaveBeenCalledWith(element);
    expect(field<{ setScene: ReturnType<typeof vi.fn> }>(subject, 'modelManager').setScene).toHaveBeenCalledTimes(1);
    expect(eventManager.registerClickHandler).toHaveBeenCalledTimes(1);
    expect(addEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function));
    expect(requestAnimationFrame).toHaveBeenCalled();
    expect(subject.getCameraActions()).not.toBeNull();

    // The keyboard reaches the same camera actions the panel drives.
    const controls = field<{ update: ReturnType<typeof vi.fn> }>(subject, 'controls');
    controls.update.mockClear();
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true }));
    expect(controls.update).toHaveBeenCalled();
  });

  it('#480 the click handler asks the host for the offered areas, none without the callback', async () => {
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 101);
    const offered = [{ textureId: 'parts1', color: '#ff0000' }];
    const subject = new ThreeJSScene({ getPickAreas: () => offered });
    await subject.init(document.createElement('canvas'));
    const register = field<{ registerClickHandler: ReturnType<typeof vi.fn> }>(
      subject,
      'eventManager',
    ).registerClickHandler;
    const getPickAreas = register.mock.calls[0]![2] as () => unknown;
    expect(getPickAreas()).toBe(offered);

    const bare = new ThreeJSScene({});
    await bare.init(document.createElement('canvas'));
    const bareRegister = field<{ registerClickHandler: ReturnType<typeof vi.fn> }>(
      bare,
      'eventManager',
    ).registerClickHandler;
    expect((bareRegister.mock.calls[0]![2] as () => unknown)()).toEqual([]);
  });

  it('runs wrapper operations, busy notifications and thumbnail restore flow', async () => {
    const { subject, host, currentModel, modelManager, textureManager } = createSubject();
    vi.spyOn(internals(subject) as { waitForSceneSettle: () => Promise<void> }, 'waitForSceneSettle').mockResolvedValue(
      undefined,
    );
    const animateCameraToMask = vi.spyOn(
      internals(subject) as { animateCameraToMask: (f: AreaFocus, key: unknown) => void },
      'animateCameraToMask',
    );
    const render = vi.spyOn(internals(subject) as { render: () => void }, 'render');

    textureManager.applyMaskToMainTexture.mockResolvedValue({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: Promise.resolve(focusAt([1, 1, 1])),
    });

    await subject.loadModel('/models/femur.glb', 'model-1', true, 'q-1');
    await subject.removeModel('model-1');
    await subject.addMainTexture('/textures/main.png', 'model-1');
    await subject.removeMainTexture('model-1');
    await subject.addOtherTexture('/textures/mask.png', 'mask-1', 'model-1');
    await subject.switchOtherTexture('model-1', 'mask-1');
    await subject.switchToMainTexture('model-1');
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000', 0.4);
    await subject.areaFocusSettled();

    currentModel.addOtherTexture('mask-1', new THREE.Texture());
    Object.assign(internals(subject), { lastSelectedTextureId: 'mask-1' });
    const thumbnail = await subject.getThumbnail('model-1', 120, 80);

    expect(modelManager.loadModel).toHaveBeenCalledWith('/models/femur.glb', 'model-1', true, 'q-1');
    expect(modelManager.removeModel).toHaveBeenCalledWith('model-1', expect.any(Function));
    // Removing the file must also drop the registration and the cached bytes, or a later display request would
    // reload the model the user has just deleted.
    expect(modelManager.forgetModel).toHaveBeenCalledWith('model-1');
    expect(textureManager.addMainTexture).toHaveBeenCalledWith(
      '/textures/main.png',
      currentModel,
      { Authorization: 'Bearer token-1' },
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(textureManager.removeMainTexture).toHaveBeenCalledWith(currentModel);
    expect(textureManager.addOtherTexture).toHaveBeenCalledWith(
      '/textures/mask.png',
      'mask-1',
      currentModel,
      { Authorization: 'Bearer token-1' },
      expect.any(Function),
      expect.any(AbortSignal),
    );
    expect(textureManager.switchOtherTexture).toHaveBeenCalled();
    expect(textureManager.switchToMainTexture).toHaveBeenCalled();
    expect(animateCameraToMask).toHaveBeenCalledWith(expect.objectContaining({ target: [1, 1, 1] }), {
      modelId: 'model-1',
      textureId: 'mask-1',
      color: '#ff0000',
    });
    expect(thumbnail).toBe('data:image/png;base64,thumb');
    expect(render).toHaveBeenCalled();
    expect(host.onBusyChange).toHaveBeenCalledWith('apply-mask');
    expect(host.onBusyChange).toHaveBeenLastCalledWith(null);
  });

  it('a highlight drawn again keeps the view and still knows where "Zaměřit oblast" flies', async () => {
    const { subject, currentModel, textureManager } = createSubject();
    const animate = vi.spyOn(
      internals(subject) as { animateCameraToMask: (f: AreaFocus, key: unknown) => void },
      'animateCameraToMask',
    );
    textureManager.applyMaskToMainTexture.mockResolvedValue({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: Promise.resolve(focusAt([1, 1, 1])),
    });

    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000', 0.4, null, 'shown', true);
    await subject.areaFocusSettled();

    expect(animate).not.toHaveBeenCalled();
    expect(subject.getLastAreaFocus()?.focus.target).toEqual([1, 1, 1]);
  });

  it('handles clear, animation helpers and the busy stack', async () => {
    const { subject, host, disposalManager } = createSubject();

    await subject.clear();
    expect(disposalManager.clearScene).toHaveBeenCalledTimes(1);

    field<THREE.PerspectiveCamera>(subject, 'camera').position.set(5, 0, 0);
    call(subject, 'animateCameraToMask', focusAt([1, 0, 0]), { modelId: 'model-1', textureId: 'm', color: '#fff' });
    expect(field<{ active: boolean }>(subject, 'cameraAnimation').active).toBe(true);

    Object.assign(internals(subject), {
      cameraAnimation: {
        active: true,
        start: Date.now() - 2000,
        duration: 1000,
        startPos: new THREE.Vector3(0, 0, 0),
        targetPos: new THREE.Vector3(1, 1, 1),
        controlsStartTarget: new THREE.Vector3(0, 0, 0),
        controlsTargetTarget: new THREE.Vector3(1, 1, 1),
      },
      isAnimating: true,
    });
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 55);
    call(subject, 'animate');
    expect(field<{ active: boolean }>(subject, 'cameraAnimation').active).toBe(false);

    // Nested operations report the innermost one, then the outer one again, then idle.
    host.onBusyChange.mockClear();
    await call<Promise<void>>(subject, 'runWithAction', 'outer', () =>
      call<Promise<void>>(subject, 'runWithAction', 'inner', async () => undefined),
    );
    expect(host.onBusyChange.mock.calls.map(([d]) => d)).toEqual(['outer', 'inner', 'outer', null]);

    host.getToken.mockResolvedValue('');
    await expect(call(subject, 'getAuthHeaders')).resolves.toEqual({});
    const anonymous = new ThreeJSScene();
    await expect(call(anonymous, 'getAuthHeaders')).resolves.toEqual({});
  });

  it('handles background warnings and fitCamera fallback failures', async () => {
    const { subject, modelManager } = createSubject();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await subject.setBackground({ type: 'unknown', value: null } as never);

    modelManager.findModel.mockReturnValue(null);
    vi.spyOn(subject, 'showModelById').mockRejectedValue(new Error('missing'));
    await subject.fitCameraToModel('missing-model');

    expect(warn).toHaveBeenCalledWith('Invalid background spec', expect.objectContaining({ type: 'unknown' }));
    expect(warn).toHaveBeenCalledWith('fitCameraToModel: model not found', 'missing-model');
  });
});

// #268: the camera flies to the focus the worker computed (target on the surface, distance by the area's size),
// jumps with reduced motion, stops when the user takes over, and "Zaměřit oblast" flies back to it.
describe('#268 camera to the area', () => {
  // A model fit as the mock module defines it: restoreAllMocks keeps a return value a test set, so no test here sees
  // another test's model.
  beforeEach(() => {
    vi.mocked(SceneSetup.fitCameraToBox)
      .mockReset()
      .mockImplementation(() => ({ center: new THREE.Vector3(), targetPos: new THREE.Vector3(1, 1, 1), radius: 1 }));
  });
  type Animation = { active: boolean; targetPos: THREE.Vector3 | null; controlsTargetTarget: THREE.Vector3 | null };
  const animation = (subject: ThreeJSScene) => field<Animation>(subject, 'cameraAnimation');
  /** Runs the render loop once with the flight finished. */
  function finishFlight(subject: ThreeJSScene) {
    Object.assign(field<Record<string, unknown>>(subject, 'cameraAnimation'), { start: Date.now() - 10_000 });
    Object.assign(internals(subject), { isAnimating: true });
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 7);
    call(subject, 'animate');
    Object.assign(internals(subject), { isAnimating: false });
  }
  const reducedMotion = (matches: boolean) =>
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: matches && query.includes('reduce'), media: query }));

  it('a selected area: the worker gets the view, the camera flies to the focus and marks its arrival', async () => {
    const { subject, currentModel, textureManager } = createSubject();
    // #497: no frame of the flight runs before finishFlight, however slow the runner (no arrival mark too early).
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1);
    const onAreaFocus = vi.fn();
    Object.assign(internals(subject), { callbacks: { onAreaFocus } });
    const camera = field<THREE.PerspectiveCamera>(subject, 'camera');
    camera.fov = 45;
    camera.aspect = 1.5;
    textureManager.applyMaskToMainTexture.mockResolvedValue({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: Promise.resolve(focusAt([0, 1, 0], { occluded: true, occlusion: 0.5, occluders: ['lebka'] })),
    });
    performance.clearMarks(AREA_FOCUSED_MARK);

    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000', 0.4);
    await subject.areaFocusSettled();

    expect(textureManager.applyMaskToMainTexture.mock.calls[0]![7]).toEqual({
      fovY: Math.PI / 4,
      aspect: 1.5,
      minDistance: 0.01,
      maxDistance: 100,
    });
    expect(animation(subject).active).toBe(true);
    expect(animation(subject).targetPos!.toArray()).toEqual([0, 1, 2]);
    expect(animation(subject).controlsTargetTarget!.toArray()).toEqual([0, 1, 0]);
    expect(onAreaFocus).toHaveBeenCalledWith({
      modelId: 'model-1',
      textureId: 'mask-1',
      color: '#ff0000',
      occluded: true,
      occlusion: 0.5,
      occluders: ['lebka'],
    });
    expect(performance.getEntriesByName(AREA_FOCUSED_MARK)).toHaveLength(0); // not there yet

    finishFlight(subject);
    expect(camera.position.toArray()).toEqual([0, 1, 2]);
    const marks = performance.getEntriesByName(AREA_FOCUSED_MARK) as PerformanceMark[];
    expect(marks.map((m) => m.detail)).toEqual([
      { modelId: 'model-1', textureId: 'mask-1', color: '#ff0000', occluded: true, occlusion: 0.5, occluders: 1 },
    ]);
    performance.clearMarks(AREA_FOCUSED_MARK);
  });

  it('prefers-reduced-motion: the camera jumps to the area at once, no flight', async () => {
    reducedMotion(true);
    const { subject, currentModel, textureManager } = createSubject();
    textureManager.applyMaskToMainTexture.mockResolvedValue({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: Promise.resolve(focusAt([1, 0, 0])),
    });
    performance.clearMarks(AREA_FOCUSED_MARK);

    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000');
    await subject.areaFocusSettled();

    expect(animation(subject).active).toBe(false);
    expect(field<THREE.PerspectiveCamera>(subject, 'camera').position.toArray()).toEqual([1, 0, 2]);
    expect(field<{ target: THREE.Vector3 }>(subject, 'controls').target.toArray()).toEqual([1, 0, 0]);
    expect(performance.getEntriesByName(AREA_FOCUSED_MARK)).toHaveLength(1);
    performance.clearMarks(AREA_FOCUSED_MARK);

    // The model fit (default view) jumps too.
    vi.mocked(SceneSetup.fitCameraToBox).mockReturnValue({
      radius: 1,
      center: new THREE.Vector3(0, 0, 0),
      targetPos: new THREE.Vector3(0, 0, 5),
    });
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1);
    await subject.fitCameraToModel('model-1');
    expect(animation(subject).active).toBe(false);
    expect(field<THREE.PerspectiveCamera>(subject, 'camera').position.toArray()).toEqual([0, 0, 5]);
  });

  it('a press, wheel, orbit gesture or camera operation stops the flight where it is (no arrival mark)', async () => {
    reducedMotion(false);
    const controls = Object.assign(new THREE.EventDispatcher<{ start: object }>(), {
      target: new THREE.Vector3(),
      update: vi.fn(),
      minDistance: 0.01,
      maxDistance: 100,
    });
    vi.mocked(SceneSetup.createControls).mockReturnValueOnce(controls as never);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1);
    const subject = new ThreeJSScene();
    const canvas = document.createElement('canvas');
    await subject.init(canvas);
    performance.clearMarks(AREA_FOCUSED_MARK);
    const fly = () => {
      call(subject, 'animateCameraToMask', focusAt([0, 0, 0]), { modelId: 'm', textureId: 't', color: '#fff' });
      expect(animation(subject).active).toBe(true);
    };

    fly();
    canvas.dispatchEvent(new Event('pointerdown'));
    expect(animation(subject).active).toBe(false);
    fly();
    canvas.dispatchEvent(new Event('wheel'));
    expect(animation(subject).active).toBe(false);
    fly();
    controls.dispatchEvent({ type: 'start' });
    expect(animation(subject).active).toBe(false);
    fly();
    subject.getCameraActions()!.rotateLeft();
    expect(animation(subject).active).toBe(false);
    fly();
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }));
    expect(animation(subject).active).toBe(false);

    finishFlight(subject);
    expect(performance.getEntriesByName(AREA_FOCUSED_MARK)).toHaveLength(0);

    // After dispose nothing is listening any more.
    subject.dispose();
    call(subject, 'startCameraAnimation', new THREE.Vector3(0, 0, 5), new THREE.Vector3());
    expect(animation(subject).active).toBe(true);
    canvas.dispatchEvent(new Event('pointerdown'));
    expect(animation(subject).active).toBe(true);
  });

  it('#268 the scene’s camera operations: presets and R go through viewModelFrom (orbit), after stopping a running flight', async () => {
    reducedMotion(false);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1);
    const subject = new ThreeJSScene();
    await subject.init(document.createElement('canvas'));
    const viewFrom = vi.spyOn(
      internals(subject) as { viewModelFrom: (direction: THREE.Vector3) => void },
      'viewModelFrom',
    );
    viewFrom.mockImplementation(() => undefined);
    call(subject, 'animateCameraToMask', focusAt([0, 0, 0]), { modelId: 'm', textureId: 't', color: '#fff' });
    expect(animation(subject).active).toBe(true);

    subject.getCameraActions()!.view('-z');
    expect(animation(subject).active).toBe(false); // interrupted first
    subject.getCameraActions()!.reset();
    const directions = viewFrom.mock.calls.map(([direction]) => direction.toArray());
    expect(directions[0]).toEqual([0, 0, -1]);
    expect(directions[1]).toEqual([...DEFAULT_VIEW_DIRECTION]);
    subject.dispose();
  });

  describe('a result with the correct area opens with that area in view', () => {
    const result = (selected: string | null, keepView = false) => {
      reducedMotion(false);
      const made = createSubject();
      let resolve: (focus: AreaFocus) => void = () => undefined;
      made.textureManager.applyMaskToMainTexture.mockResolvedValue({
        model: made.currentModel,
        lastSelectedTextureId: 'mask-1',
        focus: Promise.resolve(selected ? focusAt([0, 0, 0], { radius: 0.5 }) : null),
        correctFocus: new Promise<AreaFocus>((done) => (resolve = done)),
      });
      const applied = made.subject.applyMaskToMainTexture(
        'model-1',
        'mask-1',
        selected,
        0.5,
        { textureId: 'mask-1', color: '#00ff00' },
        'shown',
        keepView,
      );
      const settle = async () => {
        await applied;
        resolve(focusAt([0, 0, -1]));
        await made.subject.areaFocusSettled();
      };
      return { ...made, applied, settle };
    };

    it('flies to the correct area; "Zaměřit oblast" still flies to the student’s own', async () => {
      const { subject, settle } = result('#ff0000');
      await settle();
      expect(animation(subject).active).toBe(true);
      expect(animation(subject).controlsTargetTarget!.toArray()).toEqual([0, 0, -1]);
      expect(subject.getLastAreaFocus()).toMatchObject({ color: '#ff0000' });
      expect(subject.focusArea('model-1', 'mask-1', '#00ff00')).toBe(false); // another colour
      expect(subject.focusArea('model-2', 'mask-1', '#ff0000')).toBe(false); // another model

      const camera = field<THREE.PerspectiveCamera>(subject, 'camera');
      camera.fov = 45;
      camera.aspect = 0.5; // a narrow (portrait) canvas: further away than the focus computed before
      vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1);
      expect(subject.focusArea('model-1', 'mask-1', '#FF0000')).toBe(true);
      const { focusDistance } = await import('../../src/scene/areaFocus');
      const expected = focusDistance(0.5, { fovY: Math.PI / 4, aspect: 0.5, minDistance: 0.01, maxDistance: 100 });
      expect(animation(subject).targetPos!.z).toBeCloseTo(expected, 6);
    });

    it('also when the question was not answered; "Zaměřit oblast" then flies back to the correct area', async () => {
      const { subject, settle } = result(null);
      await settle();
      expect(animation(subject).controlsTargetTarget!.toArray()).toEqual([0, 0, -1]);
      expect(subject.focusArea('model-1', 'mask-1', '#00ff00')).toBe(true);
    });

    it('keeps the correct area for "Zaměřit oblast" when an unanswered result is drawn again', async () => {
      const { subject, settle } = result(null, true);
      await settle();
      expect(animation(subject).active).toBe(false);
      expect(subject.focusArea('model-1', 'mask-1', '#00ff00')).toBe(true);
    });

    it('opens the next question on the same scene on its correct area, though the last one was turned', async () => {
      const { subject, currentModel, textureManager, settle } = result('#ff0000');
      await settle();
      call(subject, 'userTakesCamera'); // the student turns the model of the first question
      textureManager.applyMaskToMainTexture.mockResolvedValue({
        model: currentModel,
        lastSelectedTextureId: 'mask-1',
        focus: Promise.resolve(null),
        correctFocus: Promise.resolve(focusAt([0, 0, 5])),
      });
      const correct = { textureId: 'mask-1', color: '#0000ff' };
      await subject.applyMaskToMainTexture('model-1', 'mask-1', null, 0.5, correct, 'shown');
      await subject.areaFocusSettled();
      expect(animation(subject).controlsTargetTarget!.toArray()).toEqual([0, 0, 5]);
    });

    it('keeps the view when the result is drawn again', async () => {
      const { subject, settle } = result('#ff0000', true);
      await settle();
      expect(animation(subject).active).toBe(false);
      expect(subject.getLastAreaFocus()).toMatchObject({ color: '#ff0000' });
    });

    it('keeps the view of a student who moved the camera meanwhile', async () => {
      const { subject, applied, settle } = result('#ff0000');
      await applied;
      call(subject, 'userTakesCamera');
      await settle();
      expect(animation(subject).active).toBe(false);
      expect(subject.getLastAreaFocus()).toMatchObject({ color: '#ff0000' });
    });
  });

  it('a quiz texture question (highlight on the shown texture) flies to the selected area the same way (#251)', async () => {
    reducedMotion(false);
    const { subject, currentModel, textureManager } = createSubject();
    textureManager.applyMaskToMainTexture.mockResolvedValue({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: Promise.resolve(focusAt([0, 0, 1])),
    });
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000', 0.5, null, 'shown');
    await subject.areaFocusSettled();
    expect(textureManager.applyMaskToMainTexture.mock.calls[0]![6]).toBe('shown');
    expect(animation(subject).active).toBe(true);
    expect(animation(subject).controlsTargetTarget!.toArray()).toEqual([0, 0, 1]);
  });

  it('a stale focus never flies: area B chosen while the focus of A is still computed (DEVCR-268 m1)', async () => {
    reducedMotion(false);
    const { subject, currentModel, textureManager } = createSubject();
    const onAreaFocus = vi.fn();
    Object.assign(internals(subject), { callbacks: { onAreaFocus } });
    let resolveA: (focus: AreaFocus) => void = () => undefined;
    textureManager.applyMaskToMainTexture
      .mockResolvedValueOnce({
        model: currentModel,
        lastSelectedTextureId: 'mask-1',
        focus: new Promise<AreaFocus | null>((resolve) => (resolveA = resolve)),
      })
      .mockResolvedValueOnce({
        model: currentModel,
        lastSelectedTextureId: 'mask-1',
        focus: Promise.resolve(focusAt([0, 5, 0])),
      });

    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000'); // A: highlight done, focus pending
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#00ff00'); // B does not wait for A's focus
    await subject.areaFocusSettled();
    resolveA(focusAt([0, -5, 0]));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(animation(subject).controlsTargetTarget!.toArray()).toEqual([0, 5, 0]);
    expect(onAreaFocus.mock.calls.map(([info]) => (info as { color: string }).color)).toEqual(['#00ff00']);
    // A deselection (back to a texture) also drops a pending focus.
    let resolveC: (focus: AreaFocus) => void = () => undefined;
    textureManager.applyMaskToMainTexture.mockResolvedValueOnce({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: new Promise<AreaFocus | null>((resolve) => (resolveC = resolve)),
    });
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#0000ff');
    await subject.switchToMainTexture('model-1');
    resolveC(focusAt([9, 9, 9]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onAreaFocus).toHaveBeenCalledTimes(1);
  });

  it('#268 a preset (or the default view) pressed while the area focus is still computed wins: the late focus does not fly, "Zaměřit oblast" still can', async () => {
    reducedMotion(false);
    const { subject, currentModel, textureManager } = createSubject();
    const onAreaFocus = vi.fn();
    Object.assign(internals(subject), { callbacks: { onAreaFocus } });
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 7);
    vi.mocked(SceneSetup.fitCameraToBox).mockReturnValue({
      radius: 1,
      center: new THREE.Vector3(0, 0, 0),
      targetPos: new THREE.Vector3(0, 0, -5),
    });
    let resolveA: (focus: AreaFocus) => void = () => undefined;
    textureManager.applyMaskToMainTexture.mockResolvedValueOnce({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: new Promise<AreaFocus | null>((resolve) => (resolveA = resolve)),
    });
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000'); // highlight done, focus pending
    // "Zezadu" (CameraActions.view and reset both go through viewModelFrom, the viewFrom hook).
    call(subject, 'viewModelFrom', new THREE.Vector3(0, 0, -1));
    resolveA(focusAt([0, -5, 0]));
    await subject.areaFocusSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(animation(subject).targetPos!.toArray()).toEqual([0, 0, -5]); // still the preset's flight
    expect(onAreaFocus).not.toHaveBeenCalled();
    // The focus is kept: "Zaměřit oblast" afterwards flies to the area.
    expect(subject.getLastAreaFocus()).toMatchObject({ modelId: 'model-1', textureId: 'mask-1', color: '#ff0000' });
    expect(subject.focusArea('model-1', 'mask-1', '#ff0000')).toBe(true);
    expect(animation(subject).controlsTargetTarget!.toArray()).toEqual([0, -5, 0]);
  });

  it('#268 prefers-reduced-motion: a preset or the default view jumps there at once, no orbit flight', () => {
    reducedMotion(true);
    const { subject } = createSubject();
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 7);
    vi.mocked(SceneSetup.fitCameraToBox).mockReturnValue({
      radius: 1,
      center: new THREE.Vector3(0, 0.5, 0),
      targetPos: new THREE.Vector3(0, 0.5, -5),
    });
    const camera = field<THREE.PerspectiveCamera>(subject, 'camera');
    camera.position.set(0, 0, 5);
    call(subject, 'viewModelFrom', new THREE.Vector3(0, 0, -1));
    expect(animation(subject).active).toBe(false);
    expect(camera.position.toArray()).toEqual([0, 0.5, -5]);
    expect(field<{ target: THREE.Vector3 }>(subject, 'controls').target.toArray()).toEqual([0, 0.5, 0]);
  });

  it('#615 a press after the highlight was asked for, before it is applied (model downloading), keeps the view', async () => {
    reducedMotion(false);
    const { currentModel, textureManager, modelManager } = createSubject();
    const subject = new ThreeJSScene();
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1);
    const canvas = document.createElement('canvas');
    await subject.init(canvas);
    Object.assign(internals(subject), { modelManager, textureManager });
    textureManager.applyMaskToMainTexture.mockResolvedValue({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: Promise.resolve(focusAt([0, -5, 0])),
    });

    subject.holdView(); // the request
    canvas.dispatchEvent(new Event('pointerdown'));
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000');
    await subject.areaFocusSettled();
    expect(animation(subject).active).toBe(false);
    expect(subject.getLastAreaFocus()).toMatchObject({ color: '#ff0000' });

    // The next request is its own: with no input since, it flies.
    subject.holdView();
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000');
    await subject.areaFocusSettled();
    expect(animation(subject).active).toBe(true);
    subject.dispose();
  });

  it('#724 a view from before: a running flight ends, a view asked for meanwhile still comes', () => {
    const { subject } = createSubject();
    Object.assign(animation(subject), { active: true });
    const still = subject.holdView(); // "show the whole model", pressed while the model of a retry loads

    subject.setView({ position: new THREE.Vector3(1, 2, 3), target: new THREE.Vector3() });

    expect(animation(subject).active).toBe(false);
    expect(field<THREE.PerspectiveCamera>(subject, 'camera').position.toArray()).toEqual([1, 2, 3]);
    expect(still()).toBe(true);
  });

  it('#615 the default view asked for by the app: the current model, no user input, a pending area focus dropped', async () => {
    reducedMotion(true);
    const { subject, textureManager, currentModel } = createSubject();
    vi.mocked(SceneSetup.fitCameraToBox).mockClear();
    let resolve: (focus: AreaFocus) => void = () => undefined;
    textureManager.applyMaskToMainTexture.mockResolvedValueOnce({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: new Promise<AreaFocus | null>((r) => (resolve = r)),
    });
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000');
    const still = subject.holdView();

    subject.showDefaultView();

    const [, , , , direction] = vi.mocked(SceneSetup.fitCameraToBox).mock.lastCall!;
    expect(direction!.toArray()).toEqual(new THREE.Vector3(...DEFAULT_VIEW_DIRECTION).normalize().toArray());
    // The next highlight asked for before this ran still flies: nobody took the camera.
    expect(still()).toBe(true);
    resolve(focusAt([0, -5, 0]));
    await subject.areaFocusSettled();
    expect(field<{ target: THREE.Vector3 }>(subject, 'controls').target.toArray()).not.toEqual([0, -5, 0]);
  });

  it('#615 a model switch during a flight keeps the direction the camera is heading to, not where it is', async () => {
    reducedMotion(false);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1);
    const { subject } = createSubject();
    const camera = field<THREE.PerspectiveCamera>(subject, 'camera');
    camera.position.set(0, 5, 0);
    call(subject, 'startCameraAnimation', new THREE.Vector3(0, 0, 4), new THREE.Vector3());
    vi.mocked(SceneSetup.fitCameraToBox).mockClear();

    await subject.fitCameraToModel('model-1');

    expect(vi.mocked(SceneSetup.fitCameraToBox).mock.lastCall![4]!.toArray()).toEqual([0, 0, 4]);
    // Nothing flying (the user stopped it, or it arrived): the direction the camera has.
    call(subject, 'cancelCameraAnimation');
    await subject.fitCameraToModel('model-1');
    expect(vi.mocked(SceneSetup.fitCameraToBox).mock.lastCall![4]).toBeUndefined();
  });

  it.each([
    ['a camera operation (panel button)', (s: ThreeJSScene) => s.getCameraActions()!.rotateLeft()],
    [
      'a camera key on the canvas (zoom)',
      (_s: ThreeJSScene, canvas: HTMLCanvasElement) => {
        canvas.dispatchEvent(new KeyboardEvent('keydown', { key: '+', cancelable: true }));
      },
    ],
    [
      'a press on the canvas',
      (_s: ThreeJSScene, canvas: HTMLCanvasElement) => {
        canvas.dispatchEvent(new Event('pointerdown'));
      },
    ],
    [
      'a wheel on the canvas',
      (_s: ThreeJSScene, canvas: HTMLCanvasElement) => {
        canvas.dispatchEvent(new Event('wheel'));
      },
    ],
    [
      'an orbit gesture (controls start)',
      (_s: ThreeJSScene, _c: HTMLCanvasElement, controls: THREE.EventDispatcher<{ start: object }>) => {
        controls.dispatchEvent({ type: 'start' });
      },
    ],
  ] as const)(
    '#268 %s while the area focus is still computed: the late focus is kept for "Zaměřit oblast" but does not fly',
    async (_name, input) => {
      reducedMotion(false);
      const { currentModel, textureManager, modelManager } = createSubject();
      const subject = new ThreeJSScene();
      const controls = Object.assign(new THREE.EventDispatcher<{ start: object }>(), {
        target: new THREE.Vector3(),
        update: vi.fn(),
        minDistance: 0.01,
        maxDistance: 100,
      });
      vi.mocked(SceneSetup.createControls).mockReturnValueOnce(controls as never);
      vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1);
      const canvas = document.createElement('canvas');
      await subject.init(canvas);
      const onAreaFocus = vi.fn();
      Object.assign(internals(subject), { modelManager, textureManager, callbacks: { onAreaFocus } });
      let resolve: (focus: AreaFocus) => void = () => undefined;
      textureManager.applyMaskToMainTexture.mockResolvedValueOnce({
        model: currentModel,
        lastSelectedTextureId: 'mask-1',
        focus: new Promise<AreaFocus | null>((r) => (resolve = r)),
      });
      await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000');

      const still = subject.holdView();
      input(subject, canvas, controls);
      expect(still()).toBe(false);
      resolve(focusAt([0, -5, 0]));
      await subject.areaFocusSettled();
      await new Promise((r) => setTimeout(r, 0));

      expect(animation(subject).active).toBe(false);
      expect(onAreaFocus).not.toHaveBeenCalled();
      expect(subject.getLastAreaFocus()).toMatchObject({ modelId: 'model-1', color: '#ff0000' });
      // "Zaměřit oblast" itself still flies.
      expect(subject.focusArea('model-1', 'mask-1', '#ff0000')).toBe(true);
      expect(animation(subject).active).toBe(true);
      expect(animation(subject).controlsTargetTarget!.toArray()).toEqual([0, -5, 0]);
      subject.dispose();
    },
  );

  it('#268 without user input in between, the area focus still flies when it settles', async () => {
    reducedMotion(false);
    const { subject, currentModel, textureManager } = createSubject();
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 1);
    let resolve: (focus: AreaFocus) => void = () => undefined;
    textureManager.applyMaskToMainTexture.mockResolvedValueOnce({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: new Promise<AreaFocus | null>((r) => (resolve = r)),
    });
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000');
    resolve(focusAt([0, -5, 0]));
    await subject.areaFocusSettled();
    expect(animation(subject).active).toBe(true);
    expect(animation(subject).controlsTargetTarget!.toArray()).toEqual([0, -5, 0]);
  });

  it('a highlight and a model switch requested together: the focus does not fly over the new model (DEVCR-268 R2)', async () => {
    reducedMotion(false);
    const { subject, currentModel, textureManager } = createSubject();
    const onAreaFocus = vi.fn();
    Object.assign(internals(subject), { callbacks: { onAreaFocus } });
    let resolveA: (focus: AreaFocus) => void = () => undefined;
    textureManager.applyMaskToMainTexture.mockResolvedValueOnce({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: new Promise<AreaFocus | null>((resolve) => (resolveA = resolve)),
    });
    // Both requested at once (no await in between).
    await Promise.all([
      subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000'),
      subject.showModelById('model-2'),
    ]);
    resolveA(focusAt([0, -5, 0]));
    await subject.areaFocusSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onAreaFocus).not.toHaveBeenCalled();
    expect(animation(subject).active).toBe(false);
  });

  // `fits`: the change flies the camera to the whole model (a view reset), so the target ends at the model's centre.
  it.each([
    ['showModelById (another model)', (s: ThreeJSScene) => s.showModelById('model-2'), false],
    ['showModelById (the same model: view reset)', (s: ThreeJSScene) => s.showModelById('model-1'), true],
    ['removeModel', (s: ThreeJSScene) => s.removeModel('model-1'), false],
    ['clear', (s: ThreeJSScene) => s.clear(), false],
    [
      'switchOtherTexture (deselect back to a texture)',
      (s: ThreeJSScene) => s.switchOtherTexture('model-1', 'mask-1'),
      false,
    ],
  ] as const)(
    'a pending focus never flies after %s: no flight, no onAreaFocus, its worker is cancelled (DEVCR-268 R2)',
    async (_name, change, fits) => {
      reducedMotion(false);
      const { subject, currentModel, modelManager, textureManager } = createSubject();
      const onAreaFocus = vi.fn();
      Object.assign(internals(subject), { callbacks: { onAreaFocus } });
      let resolveA: (focus: AreaFocus) => void = () => undefined;
      textureManager.applyMaskToMainTexture.mockResolvedValueOnce({
        model: currentModel,
        lastSelectedTextureId: 'mask-1',
        focus: new Promise<AreaFocus | null>((resolve) => (resolveA = resolve)),
      });
      await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000'); // highlight done, focus pending
      const model2 = new Model('model-2', '/model-2.glb');
      model2.modelLoader = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
      modelManager.showModelById.mockImplementation(async () => {
        modelManager.getCurrentModel.mockReturnValue(model2);
        return { model: model2, lastSelectedTextureId: null };
      });
      const controls = field<{ target: THREE.Vector3 }>(subject, 'controls');
      const camera = field<THREE.PerspectiveCamera>(subject, 'camera');
      const target = controls.target.toArray();
      const position = camera.position.toArray();
      // A view reset flies the target from the origin to the model's centre.
      vi.mocked(SceneSetup.fitCameraToBox).mockReturnValue({
        radius: 1,
        center: new THREE.Vector3(0, 0.5, 0),
        targetPos: new THREE.Vector3(0, 0.5, -5),
      });
      // #517: the clock stands still. A frame takes the flight's progress from Date.now(), and the first frame runs at
      // once when the flight starts: a clock that ticked between the two put the view reset's target 1 ms along its
      // flight (5.9e-10). #497: the render loop runs no further frame on its own; a wait for the next frame (a switch
      // to another model) still resolves.
      vi.spyOn(Date, 'now').mockReturnValue(1_000);
      const animate = field<FrameRequestCallback>(subject, 'animate');
      vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
        if (cb !== animate) setTimeout(() => cb(0), 0);
        return 1;
      });

      await change(subject);
      resolveA(focusAt([0, -5, 0]));
      await subject.areaFocusSettled();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(onAreaFocus).not.toHaveBeenCalled();
      // No flight to the area (a view reset may fit the model).
      expect(animation(subject).controlsTargetTarget?.toArray()).not.toEqual([0, -5, 0]);
      expect(controls.target.toArray()).toEqual(target);
      expect(camera.position.toArray()).toEqual(position);
      expect(textureManager.cancelPendingFocus).toHaveBeenCalled();
      // Flown to the end, the camera looks where the change put it, not at the area.
      finishFlight(subject);
      expect(controls.target.toArray()).toEqual(fits ? [0, 0.5, 0] : target);
      expect(camera.position.toArray()).toEqual(fits ? [0, 0.5, -5] : position);
    },
  );

  it('dispose while the focus is pending: no flight, no onAreaFocus, no render; the worker gets the scene signal (DEVCR-268 m2)', async () => {
    reducedMotion(true);
    const { subject, currentModel, textureManager } = createSubject();
    const onAreaFocus = vi.fn();
    Object.assign(internals(subject), { callbacks: { onAreaFocus } });
    let resolve: (focus: AreaFocus) => void = () => undefined;
    textureManager.applyMaskToMainTexture.mockResolvedValueOnce({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      focus: new Promise<AreaFocus | null>((r) => (resolve = r)),
    });
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000');
    const signal = textureManager.applyMaskToMainTexture.mock.calls[0]![8] as AbortSignal;
    expect(signal).toBeInstanceOf(AbortSignal);
    const renderer = field<{ render: ReturnType<typeof vi.fn> }>(subject, 'renderer');
    const camera = field<THREE.PerspectiveCamera>(subject, 'camera');
    const before = camera.position.toArray();

    subject.dispose();
    expect(signal.aborted).toBe(true);
    renderer.render.mockClear();
    resolve(focusAt([3, 3, 3]));
    await subject.areaFocusSettled();
    // Direct call after dispose bails out too.
    call(subject, 'animateCameraToMask', focusAt([4, 4, 4]), { modelId: 'model-1', textureId: 'm', color: '#fff' });

    expect(onAreaFocus).not.toHaveBeenCalled();
    expect(renderer.render).not.toHaveBeenCalled();
    expect(camera.position.toArray()).toEqual(before);
  });

  it('no focus (no triangle shows the area): the camera stays', async () => {
    const { subject } = createSubject();
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000');
    expect(animation(subject).active).toBe(false);
    expect(subject.focusArea('model-1', 'mask-1', '#ff0000')).toBe(false);
  });
});

describe('VUI the camera orientation for the view cube', () => {
  it('VUI the render loop reports the camera’s orientation when it changes, and only then', () => {
    const { subject } = createSubject();
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 7);
    const onCameraTurn = vi.fn();
    Object.assign(internals(subject), { callbacks: { onCameraTurn }, isAnimating: true });
    const camera = field<THREE.PerspectiveCamera>(subject, 'camera');
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);

    call(subject, 'animate');
    expect(onCameraTurn).toHaveBeenCalledTimes(1);
    expect(onCameraTurn.mock.calls[0]![0]).toEqual(camera.quaternion.toArray());

    call(subject, 'animate'); // nothing moved: no new report (the cube is not touched every frame)
    expect(onCameraTurn).toHaveBeenCalledTimes(1);

    camera.position.set(5, 0, 0);
    camera.lookAt(0, 0, 0);
    call(subject, 'animate');
    expect(onCameraTurn).toHaveBeenCalledTimes(2);
    expect(onCameraTurn.mock.calls[1]![0]).toEqual(camera.quaternion.toArray());
  });
});

describe('#286 area callouts in the scene', () => {
  const anchor = (key: string, point: [number, number, number]) => ({
    key,
    point,
    normal: [0, 0, 1] as [number, number, number],
    surfaceNormal: [0, 0, 1] as [number, number, number],
    surface: 1,
    triangles: 1,
  });

  function withCanvas() {
    const subject = createSubject();
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 7);
    const renderer = field<{ domElement: object }>(subject.subject, 'renderer');
    Object.assign(renderer.domElement, { clientWidth: 400, clientHeight: 300 });
    Object.assign(internals(subject.subject), { isAnimating: true });
    const camera = field<THREE.PerspectiveCamera>(subject.subject, 'camera');
    camera.aspect = 4 / 3;
    camera.updateProjectionMatrix();
    camera.position.set(0, 0, 5);
    camera.lookAt(0, 0, 0);
    return { ...subject, camera };
  }

  it('the render loop reports the visible dots of the anchors for the model on screen, when the camera changed', async () => {
    const { subject, camera } = withCanvas();
    const onFrame = vi.fn();
    await subject.setCallouts('model-1', [anchor('a', [0, 0, 0.5])], onFrame);
    call(subject, 'animate');
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(onFrame.mock.calls[0]![0]).toMatchObject({ width: 400, height: 300, items: [{ key: 'a' }] });
    call(subject, 'animate');
    expect(onFrame).toHaveBeenCalledTimes(1);
    camera.position.set(1, 0, 5);
    camera.lookAt(0.2, 0, 0);
    call(subject, 'animate');
    expect(onFrame).toHaveBeenCalledTimes(2);
  });

  it("#453: the callouts' code loads on demand; a tracking replaced or cleared while it loads never starts", async () => {
    const { subject } = withCanvas();
    const first = vi.fn();
    const second = vi.fn();
    const cleared = vi.fn();
    // Both start loading; only the newer one starts.
    const a = subject.setCallouts('model-1', [anchor('a', [0, 0, 0.5])], first);
    const b = subject.setCallouts('model-1', [anchor('b', [0, 0, 0.5])], second);
    await Promise.all([a, b]);
    call(subject, 'animate');
    expect(first).not.toHaveBeenCalled();
    expect(second.mock.calls.at(-1)![0].items).toMatchObject([{ key: 'b' }]);
    // Cleared before the code was there: nothing starts, the earlier tracking is gone too.
    const c = subject.setCallouts('model-1', [anchor('c', [0, 0, 0.5])], cleared);
    subject.clearCallouts();
    await c;
    second.mockClear();
    call(subject, 'animate');
    expect(cleared).not.toHaveBeenCalled();
  });

  it('callouts of another model than the one on screen show nothing; clearing and dispose stop them', async () => {
    const { subject } = withCanvas();
    const other = vi.fn();
    await subject.setCallouts('model-2', [anchor('a', [0, 0, 0.5])], other);
    call(subject, 'animate');
    expect(other.mock.calls.at(-1)![0].items).toEqual([]);

    const onFrame = vi.fn();
    await subject.setCallouts('model-1', [anchor('a', [0, 0, 0.5])], onFrame);
    call(subject, 'animate');
    expect(onFrame.mock.calls.at(-1)![0].items).toHaveLength(1);
    subject.clearCallouts();
    expect(onFrame.mock.calls.at(-1)![0].items).toEqual([]);
    const calls = onFrame.mock.calls.length;
    call(subject, 'animate');
    expect(onFrame.mock.calls.length).toBe(calls);

    await subject.setCallouts('model-1', [anchor('a', [0, 0, 0.5])], onFrame);
    subject.dispose();
    call(subject, 'animate');
    expect(onFrame.mock.calls.length).toBe(calls);
  });

  it("#453: the area-ID pass is made at rest from the anchors' textures and disposed with the callouts (no GPU leak)", async () => {
    const { subject, textureManager, currentModel } = withCanvas();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const areaIndex = vi.fn(() => ({
      data: new Uint8Array(1),
      width: 1,
      height: 1,
      channels: 1 as const,
      keys: ['a'],
    }));
    Object.assign(textureManager, { areaIndex });
    const run = vi.spyOn(AreaIdPass.prototype, 'run').mockResolvedValue(null);
    const dispose = vi.spyOn(AreaIdPass.prototype, 'dispose');
    // (a macrotask: the pass's code is imported on demand, #453)
    const rest = async () => {
      call(subject, 'animate');
      now += 1000;
      call(subject, 'animate');
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    await subject.setCallouts('model-1', [{ ...anchor('a', [0, 0, 0.5]), texture: 'mask' }], vi.fn());
    await rest();
    expect(areaIndex).toHaveBeenCalledWith(currentModel, 'mask');
    expect(run).toHaveBeenCalledTimes(1);
    subject.clearCallouts();
    expect(dispose).toHaveBeenCalledTimes(1);
    // Replaced by a new tracking, and on leaving.
    await subject.setCallouts('model-1', [{ ...anchor('a', [0, 0, 0.5]), texture: 'mask' }], vi.fn());
    await rest();
    await subject.setCallouts('model-1', [{ ...anchor('a', [0, 0, 0.5]), texture: 'mask' }], vi.fn());
    expect(dispose).toHaveBeenCalledTimes(2);
    await rest();
    subject.dispose();
    expect(dispose).toHaveBeenCalledTimes(3);
    // Anchors without an area-index image (none built yet): no pass at all.
    const fresh = withCanvas();
    Object.assign(fresh.textureManager, { areaIndex: vi.fn(() => null) });
    await fresh.subject.setCallouts('model-1', [anchor('a', [0, 0, 0.5])], vi.fn());
    run.mockClear();
    call(fresh.subject, 'animate');
    now += 1000;
    call(fresh.subject, 'animate');
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('#453: the selected area keeps its label when it shows only as a sliver; other slivers lose theirs', async () => {
    const { subject, textureManager } = withCanvas();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    Object.assign(textureManager, {
      areaIndex: vi.fn(() => ({ data: new Uint8Array(1), width: 1, height: 1, channels: 1 as const, keys: ['a'] })),
    });
    // The fixture image (tests/areaIdFixture.ts) for a canvas of its size: of A–E only B is not a sliver.
    const fixtureCamera = new THREE.PerspectiveCamera(50, 40 / 25, 1, 11);
    fixtureCamera.position.set(0, 0, 6);
    fixtureCamera.updateMatrixWorld();
    const { rgba, width, height } = fixtureRgba(AREA_ID_FIXTURE, () => 0.5);
    const image = decodeAreaIdImage(rgba, width, height);
    const result: AreaIdResult = {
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
    vi.spyOn(AreaIdPass.prototype, 'run').mockResolvedValue(result);
    const onFrame = vi.fn();
    subject.setCalloutSelected('d');
    await subject.setCallouts(
      'model-1',
      ['a', 'b', 'c', 'd', 'e'].map((key) => ({ ...anchor(key, [0, 0, 0.5]), texture: 'mask' })),
      onFrame,
    );
    call(subject, 'animate');
    now += 1000;
    call(subject, 'animate');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const keys = onFrame.mock.calls
      .at(-1)![0]
      .items.map((item: { key: string }) => item.key)
      .sort();
    expect(keys).toEqual(['b', 'd']);
    vi.restoreAllMocks();
  });

  it('#453: the pass answers nothing for callouts of a model that is not the one shown', async () => {
    const { subject, textureManager } = withCanvas();
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const areaIndex = vi.fn(() => ({
      data: new Uint8Array(1),
      width: 1,
      height: 1,
      channels: 1 as const,
      keys: ['a'],
    }));
    Object.assign(textureManager, { areaIndex });
    const run = vi.spyOn(AreaIdPass.prototype, 'run').mockResolvedValue(null);
    await subject.setCallouts('model-2', [{ ...anchor('a', [0, 0, 0.5]), texture: 'mask' }], vi.fn());
    call(subject, 'animate');
    now += 1000;
    call(subject, 'animate');
    await Promise.resolve();
    expect(run).not.toHaveBeenCalled();
    expect(areaIndex).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('computes the anchors through the texture manager with RGB colours; unknown model: null; the selection is kept for a new tracking', async () => {
    const { subject, textureManager, currentModel } = withCanvas();
    const computeAreaAnchors = vi.fn(async () => [anchor('a', [0, 0, 0.5])]);
    Object.assign(textureManager, {
      computeAreaAnchors,
      hexToRgb: (hex: string) => ({ r: Number.parseInt(hex.slice(1, 3), 16), g: 0, b: 0 }),
    });
    const abort = new AbortController();
    const result = await subject.computeAreaAnchors('model-1', 'mask', [{ key: 'a', color: '#ff0000' }], abort.signal);
    expect(result).toHaveLength(1);
    expect(computeAreaAnchors).toHaveBeenCalledWith(
      currentModel,
      'mask',
      [{ key: 'a', color: { r: 255, g: 0, b: 0 } }],
      expect.any(AbortSignal),
    );
    expect(await subject.computeAreaAnchors('missing', 'mask', [])).toBeNull();

    subject.setCalloutSelected('a');
    const onFrame = vi.fn();
    await subject.setCallouts('model-1', [anchor('a', [0, 0, 0.5]), anchor('b', [0.1, 0, 0.5])], onFrame);
    call(subject, 'animate');
    expect(onFrame.mock.calls.at(-1)![0].items[0].key).toBe('a');
  });
});
