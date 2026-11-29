import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Model } from './Model';
import { AREA_HIGHLIGHTED_MARK, MODEL_RENDERED_MARK, ThreeJSScene } from './ThreeJSScene';
import { SceneSetup } from './SceneSetup';
import type { SceneCallbacks } from './types';

// Ported from the old ThreeJSScene.test.ts (11 tests). Vaadin's `$server` became SceneCallbacks, the GUIManager panel
// became the React ViewerControls (its camera actions are created by the scene), and background changes no longer
// travel through window events.

vi.mock('./ModelManager', () => ({
  ModelManager: class {
    setScene = vi.fn();
    getCurrentModel = vi.fn(() => null);
    findModel = vi.fn(() => null);
    showModelById = vi.fn();
    removeQuestionId = vi.fn();
    removeModel = vi.fn();
    removeFromList = vi.fn();
    forgetModel = vi.fn();
    clear = vi.fn();
    loadModel = vi.fn();
  },
}));

vi.mock('./EventManager', () => ({
  EventManager: class {
    createResizeHandler = vi.fn(() => vi.fn());
    registerResizeObserver = vi.fn(() => null);
    registerClickHandler = vi.fn();
    dispose = vi.fn();
  },
}));

vi.mock('./SceneSetup', () => ({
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
    removeQuestionId: vi.fn(),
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
    removeOtherTextures: vi.fn(),
    applyMaskToMainTexture: vi.fn(
      async (): Promise<{ model: Model; lastSelectedTextureId: string; maskCenter: THREE.Vector3 | null }> => ({
        model: currentModel,
        lastSelectedTextureId: 'mask-1',
        maskCenter: null,
      }),
    ),
    loadTextureWithAuth: vi.fn(async () => new THREE.Texture()),
    getSurfaceNormal: vi.fn((): THREE.Vector3 | null => new THREE.Vector3(0, 0, 1)),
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
    controls: { target: new THREE.Vector3(), update: vi.fn() },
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

  it('sets color and image backgrounds, rejects a cube map and renders scene', async () => {
    const { subject, textureManager } = createSubject();
    const render = vi.spyOn(internals(subject) as { render: () => void }, 'render');
    const cubeTexture = new THREE.CubeTexture();
    vi.spyOn(THREE.CubeTextureLoader.prototype, 'setPath').mockReturnThis();
    vi.spyOn(THREE.CubeTextureLoader.prototype, 'load').mockReturnValue(cubeTexture);
    const scene = field<THREE.Scene>(subject, 'scene');

    await subject.setBackground({ type: 'color', value: '#112233' });
    expect((scene.background as THREE.Color).getHexString()).toBe('112233');

    const imageTexture = new THREE.Texture();
    textureManager.loadTextureWithAuth.mockResolvedValue(imageTexture);
    await subject.setBackground({ type: 'image', value: '/images/background.png' });
    expect(scene.background).toBe(imageTexture);
    expect(textureManager.loadTextureWithAuth).toHaveBeenCalledWith(
      '/images/background.png',
      { Authorization: 'Bearer token-1' },
      undefined,
      expect.any(AbortSignal),
    );

    // The cube map is no longer offered (DEVCR-V3 F2: its faces load through <img>, without Authorization).
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await subject.setBackground({
      type: 'cube',
      value: { path: 'skybox/', files: ['px', 'nx', 'py', 'ny', 'pz', 'nz'] },
    } as never);
    expect(scene.background).toBe(imageTexture);
    expect(warn).toHaveBeenCalledWith('Invalid background spec', expect.objectContaining({ type: 'cube' }));
    expect(THREE.CubeTextureLoader.prototype.load).not.toHaveBeenCalled();
    expect(render).toHaveBeenCalledTimes(2);
  });

  it('restores the default background without loading anything', async () => {
    const { subject } = createSubject();
    const render = vi.spyOn(internals(subject) as { render: () => void }, 'render');
    const custom = new THREE.Texture();
    const dispose = vi.spyOn(custom, 'dispose');
    const load = vi.spyOn(THREE.CubeTextureLoader.prototype, 'load');
    Object.assign(internals(subject), { currentBackgroundTexture: custom });
    field<THREE.Scene>(subject, 'scene').background = custom;

    await subject.restoreDefaultBackground();

    expect(field<THREE.Scene>(subject, 'scene').background).toBeNull();
    expect(field(subject, 'currentBackgroundTexture')).toBeNull();
    expect(dispose).toHaveBeenCalledTimes(1);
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

  it('runs wrapper operations, busy notifications and thumbnail restore flow', async () => {
    const { subject, host, currentModel, modelManager, textureManager } = createSubject();
    vi.spyOn(internals(subject) as { waitForSceneSettle: () => Promise<void> }, 'waitForSceneSettle').mockResolvedValue(
      undefined,
    );
    const animateCameraToMask = vi.spyOn(
      internals(subject) as { animateCameraToMask: (v: THREE.Vector3) => void },
      'animateCameraToMask',
    );
    const render = vi.spyOn(internals(subject) as { render: () => void }, 'render');

    textureManager.applyMaskToMainTexture.mockResolvedValue({
      model: currentModel,
      lastSelectedTextureId: 'mask-1',
      maskCenter: new THREE.Vector3(1, 1, 1),
    });

    await subject.loadModel('/models/femur.glb', 'model-1', true, 'q-1');
    await subject.removeModel('model-1');
    await subject.addMainTexture('/textures/main.png', 'model-1');
    await subject.removeMainTexture('model-1');
    await subject.addOtherTexture('/textures/mask.png', 'mask-1', 'model-1');
    await subject.switchOtherTexture('model-1', 'mask-1');
    await subject.switchToMainTexture('model-1');
    await subject.applyMaskToMainTexture('model-1', 'mask-1', '#ff0000', 0.4);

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
    expect(animateCameraToMask).toHaveBeenCalledWith(expect.any(THREE.Vector3));
    expect(thumbnail).toBe('data:image/png;base64,thumb');
    expect(render).toHaveBeenCalled();
    expect(host.onBusyChange).toHaveBeenCalledWith('apply-mask');
    expect(host.onBusyChange).toHaveBeenLastCalledWith(null);
  });

  it('handles clearModel branches, clear, animation helpers and the busy stack', async () => {
    const { subject, host, currentModel, modelManager, textureManager, disposalManager } = createSubject();
    currentModel.questions = ['q-1'];

    await subject.clearModel('model-1', 'q-1', false);
    expect(textureManager.removeMainTexture).not.toHaveBeenCalled();

    currentModel.questions = [];
    await subject.clearModel('model-1', 'q-1', true);
    expect(textureManager.removeMainTexture).toHaveBeenCalledWith(currentModel);
    expect(textureManager.removeOtherTextures).toHaveBeenCalledWith(currentModel);
    expect(modelManager.removeModel).toHaveBeenCalledWith('model-1', expect.any(Function));
    expect(modelManager.removeFromList).toHaveBeenCalledWith('model-1');

    await subject.clear();
    expect(disposalManager.clearScene).toHaveBeenCalledTimes(1);

    field<THREE.PerspectiveCamera>(subject, 'camera').position.set(5, 0, 0);
    textureManager.getSurfaceNormal.mockReturnValue(null);
    call(subject, 'animateCameraToMask', new THREE.Vector3(1, 0, 0));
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
    const { subject, modelManager, textureManager } = createSubject();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    textureManager.loadTextureWithAuth.mockRejectedValue(new Error('failed'));
    await subject.setBackground({ type: 'image', value: '/broken.png' });
    await subject.setBackground({ type: 'image', value: '   ' });
    await subject.setBackground({ type: 'unknown', value: null } as never);

    modelManager.findModel.mockReturnValue(null);
    vi.spyOn(subject, 'showModelById').mockRejectedValue(new Error('missing'));
    await subject.fitCameraToModel('missing-model');

    expect(error).toHaveBeenCalledWith('setBackground image error', expect.any(Error));
    expect(warn).toHaveBeenCalledWith('Invalid background spec', expect.objectContaining({ value: '   ' }));
    expect(warn).toHaveBeenCalledWith('Invalid background spec', expect.objectContaining({ type: 'unknown' }));
    expect(warn).toHaveBeenCalledWith('fitCameraToModel: model not found', 'missing-model');
  });
});
