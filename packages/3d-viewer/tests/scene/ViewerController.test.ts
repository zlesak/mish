import { describe, expect, it, vi } from 'vitest';
import type { ThreeJSScene } from '../../src/scene/ThreeJSScene';
import type { HighlightOptions } from '../../src/scene/types';
import { ViewerController } from '../../src/scene/ViewerController';

// Ported from the old three-javascript.test.ts (3 tests): the window.* bridge with a per-element queue became
// ViewerController, one per scene, with the same forwarding and the same "missing instance is a no-op" rule.

function sceneMock() {
  return {
    init: vi.fn(async () => undefined),
    dispose: vi.fn(),
    getCameraActions: vi.fn(() => null),
    loadModel: vi.fn(async () => undefined),
    removeModel: vi.fn(async () => undefined),
    holds: vi.fn(() => false),
    leaveStage: vi.fn(),
    addOtherTexture: vi.fn(async () => undefined),
    removeOtherTexture: vi.fn(async () => undefined),
    addMainTexture: vi.fn(async () => undefined),
    removeMainTexture: vi.fn(async () => undefined),
    switchToMainTexture: vi.fn(async () => undefined),
    switchOtherTexture: vi.fn(async () => undefined),
    showModelById: vi.fn(async () => undefined),
    applyMaskToMainTexture: vi.fn(async () => undefined),
    setBackground: vi.fn(async () => undefined),
    restoreDefaultBackground: vi.fn(async () => undefined),
    pictureSource: vi.fn((): unknown => null),
    showDefaultView: vi.fn(),
    focusArea: vi.fn((_modelId: string, _textureId: string, _color: string) => true),
    getLastAreaFocus: vi.fn(() => null),
    areaFocusSettled: vi.fn(async () => undefined),
    holdView: vi.fn((): (() => boolean) => () => true),
    computeAreaAnchors: vi.fn(async () => [] as unknown[] | null),
    setCallouts: vi.fn(),
    clearCallouts: vi.fn(),
    setCalloutSelected: vi.fn(),
    setPartsTextureMode: vi.fn(async (_mode: string) => undefined),
  };
}
type SceneMock = ReturnType<typeof sceneMock>;

/** The options of the first highlight asked of the scene. */
const options = (highlight: SceneMock['applyMaskToMainTexture']) =>
  (highlight.mock.calls[0] as unknown as [string, string, string, number, HighlightOptions?])[4];

function controllerWithMocks() {
  const instances: SceneMock[] = [];
  const controller = new ViewerController({}, () => {
    const scene = sceneMock();
    instances.push(scene);
    return scene as unknown as ThreeJSScene;
  });
  return { controller, instances };
}

describe('ViewerController (old three-javascript bridge)', () => {
  it('creates, reuses and disposes scene instances', async () => {
    const { controller, instances } = controllerWithMocks();
    const canvas = document.createElement('canvas');

    await controller.init(canvas);
    expect(instances).toHaveLength(1);
    expect(instances[0]!.init).toHaveBeenCalledWith(canvas);

    await controller.init(canvas);
    expect(instances).toHaveLength(2);
    expect(instances[0]!.dispose).toHaveBeenCalledTimes(1);

    controller.dispose();
    expect(instances[1]!.dispose).toHaveBeenCalledTimes(1);
    expect(controller.getDebugState().hasInstance).toBe(false);
  });

  it('#615 notes the request for a highlight and a focus when it is asked for, not when its turn comes', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const model = { id: 'm1', url: '/m1', textures: [{ id: 't1', url: '/t1' }] };
    const selection = { activeModelId: 'm1', textureId: 't1', highlight: { textureId: 't1', color: '#ff0000' } };
    controller.sync([model], selection);
    expect(scene.holdView).toHaveBeenCalledTimes(1);
    await controller.idle();
    // Drawn again with another strength is no new request.
    controller.setMaskOpacity(0.5, { modelId: 'm1', textureId: 't1', color: '#ff0000' });
    expect(scene.holdView).toHaveBeenCalledTimes(1);
    await controller.idle();

    // The user takes the camera while the focus is still being computed: nothing flies.
    let still = true;
    scene.holdView.mockReturnValueOnce(() => still);
    const focused = controller.focusSelectedArea();
    still = false;
    expect(await focused).toBe(false);
    expect(scene.focusArea).not.toHaveBeenCalled();
  });

  it('#615 the default view waits for the model switch before it, and leaves a camera the user took meanwhile', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    scene.holds.mockReturnValue(true);
    controller.sync([{ id: 'm1', url: '/m1' }], { activeModelId: 'm1' });
    await controller.viewDefault();
    expect(scene.showDefaultView).toHaveBeenCalledTimes(1);
    expect(scene.showModelById.mock.invocationCallOrder[0]).toBeLessThan(
      scene.showDefaultView.mock.invocationCallOrder[0]!,
    );

    scene.holdView.mockReturnValueOnce(() => false);
    await controller.viewDefault();
    // A model that failed to show leaves the one before it on screen, which is not moved.
    scene.holds.mockReturnValue(false);
    await controller.viewDefault();
    expect(scene.showDefaultView).toHaveBeenCalledTimes(1);
    // The view is owed to the next model that does get on screen, whichever it is, and once.
    scene.holds.mockReturnValue(true);
    await controller.showModel('m2');
    expect(scene.showDefaultView).toHaveBeenCalledTimes(2);
    await controller.showModel('m2');
    expect(scene.showDefaultView).toHaveBeenCalledTimes(2);
  });

  it('#615 a new scene owes no view', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const models = [{ id: 'm1', url: '/m1' }];
    controller.sync(models, { activeModelId: 'm1' });
    await controller.viewDefault();

    await controller.init(document.createElement('canvas'));
    const scene = instances[1]!;
    scene.holds.mockReturnValue(true);
    controller.sync(models, { activeModelId: 'm1' });
    await controller.idle();
    expect(scene.showDefaultView).not.toHaveBeenCalled();
  });

  it('#615 an area asked for after the default view failed is not overridden once the model is there', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    controller.sync([{ id: 'm1', url: '/m1' }], { activeModelId: 'm1' });
    await controller.viewDefault();
    await controller.applyMaskToMainTexture('m1', 't1', '#ff0000');
    scene.holds.mockReturnValue(true);
    await controller.showModel('m1');
    expect(scene.showDefaultView).not.toHaveBeenCalled();
  });

  it('#615 a failed highlight is reported as one: the model itself is on screen', async () => {
    const onError = vi.fn();
    const scene = sceneMock();
    const controller = new ViewerController({ onError, quietErrors: true }, () => scene as unknown as ThreeJSScene);
    await controller.init(document.createElement('canvas'));
    const error = new Error('worker');
    scene.applyMaskToMainTexture.mockRejectedValueOnce(error);

    await controller.applyMaskToMainTexture('m1', 't1', '#ff0000');

    expect(onError).toHaveBeenCalledWith(error, expect.objectContaining({ modelId: 'm1', highlight: 't1:#ff0000::' }));
  });

  it('#615 the same area asked for again after its highlight failed is drawn again, once', async () => {
    const scene = sceneMock();
    const controller = new ViewerController({ quietErrors: true }, () => scene as unknown as ThreeJSScene);
    await controller.init(document.createElement('canvas'));
    const selection = { activeModelId: 'm1', textureId: 't1', highlight: { textureId: 't1', color: '#ff0000' } };
    scene.applyMaskToMainTexture.mockRejectedValueOnce(new Error('worker'));
    controller.sync([{ id: 'm1', url: '/m1', textures: [{ id: 't1', url: '/t1' }] }], selection);
    await controller.idle();

    expect(controller.retryHighlight('t1', '#00ff00')).toBe(false); // another area: the sync of the change does it
    expect(controller.retryHighlight('t1', '#ff0000')).toBe(true);
    expect(controller.retryHighlight('t1', '#ff0000')).toBe(false);
    await controller.idle();
    expect(scene.applyMaskToMainTexture).toHaveBeenCalledTimes(2);
  });

  it('does not initialise a scene disposed or replaced before its turn (#528)', async () => {
    const onError = vi.fn();
    const instances: SceneMock[] = [];
    const controller = new ViewerController({ onError }, () => {
      const scene = sceneMock();
      instances.push(scene);
      return scene as unknown as ThreeJSScene;
    });
    const canvas = document.createElement('canvas');

    const disposed = controller.init(canvas);
    controller.dispose();
    await expect(disposed).resolves.toBeUndefined();
    expect(instances[0]!.init).not.toHaveBeenCalled();

    const replaced = controller.init(canvas);
    const current = controller.init(canvas);
    await Promise.all([replaced, current]);
    expect(instances[1]!.init).not.toHaveBeenCalled();
    expect(instances[2]!.init).toHaveBeenCalledExactlyOnceWith(canvas);
    expect(onError).not.toHaveBeenCalled();
  });

  it('forwards public operations to the scene in order and uses the mask opacity setting', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;

    void controller.loadModel('/models/femur.glb', 'model-1', true, 'q-1');
    void controller.showModel('model-1');
    await controller.applyMaskToMainTexture('model-1', 'texture-1', '#ff0000');

    expect(scene.loadModel).toHaveBeenCalledWith('/models/femur.glb', 'model-1', true, 'q-1');
    expect(scene.showModelById).toHaveBeenCalledWith('model-1', expect.any(AbortSignal));
    expect(scene.loadModel.mock.invocationCallOrder[0]).toBeLessThan(scene.showModelById.mock.invocationCallOrder[0]!);
    expect(scene.applyMaskToMainTexture).toHaveBeenCalledWith('model-1', 'texture-1', '#ff0000', 0.5);

    controller.maskOpacity = 0.25;
    await controller.applyMaskToMainTexture('model-1', 'texture-1', '#00ff00');
    expect(scene.applyMaskToMainTexture).toHaveBeenLastCalledWith('model-1', 'texture-1', '#00ff00', 0.25);
  });

  it('forwards the remaining operations, keeps going after a failure and ignores a missing scene', async () => {
    const onError = vi.fn();
    const instances: SceneMock[] = [];
    const controller = new ViewerController({ onError }, () => {
      const scene = sceneMock();
      instances.push(scene);
      return scene as unknown as ThreeJSScene;
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    scene.switchToMainTexture.mockRejectedValueOnce(new Error('404'));

    void controller.addOtherTexture('/textures/mask.png', 'mask-1', 'model-1');
    void controller.removeOtherTexture('model-1', 'mask-1');
    void controller.addMainTexture('/textures/main.png', 'model-1');
    void controller.removeMainTexture('model-1');
    void controller.switchToMainTexture('model-1');
    void controller.switchOtherTexture('model-1', 'mask-1');
    void controller.removeModel('model-1');
    await controller.idle();

    // The failure is attributed to the model of the operation (DEVCR-M2-6 F1).
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: '404' }), { modelId: 'model-1' });
    // removeModel('model-1') aborts the model's own queued loads (DEVCR-V3 F1): its texture downloads are skipped.
    expect(scene.addOtherTexture).not.toHaveBeenCalled();
    expect(scene.addMainTexture).not.toHaveBeenCalled();
    expect(scene.removeOtherTexture).toHaveBeenCalledWith('model-1', 'mask-1');
    expect(scene.removeMainTexture).toHaveBeenCalledWith('model-1');
    expect(scene.switchToMainTexture).toHaveBeenCalledWith('model-1');
    expect(scene.switchOtherTexture).toHaveBeenCalledWith('model-1', 'mask-1');
    expect(scene.removeModel).toHaveBeenCalledWith('model-1');

    const missing = new ViewerController();
    await expect(missing.showModel('unknown')).resolves.toBeUndefined();
    await expect(missing.loadModel('/x', 'x', false, null)).resolves.toBeUndefined();
    await expect(missing.takePicture()).resolves.toEqual({ error: 'no-model' });
  });
});

describe('ViewerController.takePicture (#674)', () => {
  const model = { id: 'm1', url: '/m1.glb', mainTextureUrl: '/main.png' };
  const drawn = (mainTexture: string | null, id = 'm1') => ({
    renderer: { getContext: () => ({ isContextLost: () => true }) },
    model: { id, mainTexture },
    pose: null,
  });

  it('pictures the model the host shows, with the main texture it asks for', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    controller.sync([model], { activeModelId: 'm1' });

    // Another model in the scene is not the one asked for.
    scene.pictureSource.mockReturnValue(drawn('/main.png', 'm2'));
    await expect(controller.takePicture()).resolves.toEqual({ error: 'no-model' });
    scene.pictureSource.mockReturnValue(drawn(null));
    await expect(controller.takePicture()).resolves.toEqual({ error: 'texture' });
    // Past the checks of the viewer, up to the renderer.
    scene.pictureSource.mockReturnValue(drawn('/main.png'));
    await expect(controller.takePicture()).resolves.toEqual({ error: 'context-lost' });
  });

  it('a picture asked for before the viewer closes is stale', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    controller.sync([model], { activeModelId: 'm1' });
    instances[0]!.pictureSource.mockReturnValue(drawn('/main.png'));
    const picture = controller.takePicture();
    controller.dispose();
    await expect(picture).resolves.toEqual({ error: 'stale' });
  });
});

describe('ViewerController.sync (React props → operations)', () => {
  const model = { id: 'm1', url: '/m1.glb', mainTextureUrl: '/main.png', textures: [{ id: 't1', url: '/t1.png' }] };

  it('a new version of a cancelled model is loaded and gets the shown texture', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    controller.sync([model], { activeModelId: 'm1' });
    controller.cancelLoading();
    await controller.idle();

    controller.sync([{ ...model, version: 2 }], { activeModelId: 'm1', textureId: 't1' });
    await controller.idle();

    expect(scene.showModelById).toHaveBeenCalledWith('m1', expect.any(AbortSignal), expect.any(Promise));
    expect(scene.switchOtherTexture).toHaveBeenCalledWith('m1', 't1');
  });

  it('after a cancelled texture download the drawn model still switches textures and areas', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    controller.sync([model], { activeModelId: 'm1' });
    await controller.idle();
    scene.holds.mockReturnValue(true);
    const added = { ...model, textures: [...model.textures, { id: 't2', url: '/t2.png' }] };
    controller.sync([added], { activeModelId: 'm1' });
    controller.cancelLoading();

    controller.sync([added], { activeModelId: 'm1', textureId: 't1' });
    controller.sync([added], { activeModelId: 'm1', textureId: 't1', highlight: { textureId: 't1', color: '#f00' } });
    await controller.idle();

    expect(scene.switchOtherTexture).toHaveBeenCalledWith('m1', 't1');
    expect(scene.applyMaskToMainTexture).toHaveBeenCalled();
  });

  it('registers a new model with its textures and shows it when active', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;

    controller.sync([model], { activeModelId: 'm1' });
    await controller.idle();

    expect(scene.loadModel).toHaveBeenCalledWith('/m1.glb', 'm1', false, null);
    expect(scene.addMainTexture).toHaveBeenCalledWith('/main.png', 'm1', expect.any(AbortSignal));
    expect(scene.addOtherTexture).toHaveBeenCalledWith('/t1.png', 't1', 'm1', expect.any(AbortSignal));
    expect(scene.showModelById).toHaveBeenCalledWith('m1', expect.any(AbortSignal), expect.any(Promise));
    expect(scene.addOtherTexture.mock.invocationCallOrder[0]).toBeLessThan(
      scene.showModelById.mock.invocationCallOrder[0]!,
    );

    controller.sync([model], { activeModelId: 'm1' });
    await controller.idle();
    expect(scene.showModelById).toHaveBeenCalledTimes(1);
  });

  it('switches texture, highlights an area and goes back to the main texture', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    controller.sync([model], { activeModelId: 'm1' });

    controller.sync([model], { activeModelId: 'm1', textureId: 't1' });
    controller.sync([model], {
      activeModelId: 'm1',
      textureId: 't1',
      highlight: { textureId: 't1', color: '#ff0000' },
    });
    controller.sync([model], { activeModelId: 'm1', textureId: null });
    await controller.idle();

    expect(scene.switchOtherTexture).toHaveBeenCalledWith('m1', 't1');
    expect(scene.applyMaskToMainTexture).toHaveBeenCalledWith('m1', 't1', '#ff0000', 0.5);
    expect(scene.switchToMainTexture).toHaveBeenLastCalledWith('m1');
  });

  it('a model without a main texture: the area is drawn on its areas texture, the others dimmed', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const own = { ...model, mainTextureUrl: null };
    controller.sync([own], { activeModelId: 'm1', highlight: { textureId: 't1', color: '#ff0000' } });
    await controller.idle();

    expect(scene.applyMaskToMainTexture).toHaveBeenCalledWith('m1', 't1', '#ff0000', 0.5, { base: 'shown' });
  });

  it('a model without a main texture: a switch of look keeps the chosen area drawn', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const own = { ...model, mainTextureUrl: null };
    const highlight = { textureId: 't1', color: '#ff0000' };
    controller.sync([own], { activeModelId: 'm1', highlight });
    controller.sync([own], { activeModelId: 'm1', textureId: 't1', highlight });
    controller.sync([own], { activeModelId: 'm1', textureId: null, highlight });
    await controller.idle();

    expect(scene.applyMaskToMainTexture).toHaveBeenCalledTimes(3);
    // The two redraws leave the camera where the user has it.
    const keep = scene.applyMaskToMainTexture.mock.calls.map(
      (call) => (call as unknown as [unknown, unknown, unknown, unknown, HighlightOptions?])[4]?.keepView ?? false,
    );
    expect(keep).toEqual([false, true, true]);
    expect(scene.switchOtherTexture).not.toHaveBeenCalled();
    expect(scene.switchToMainTexture).not.toHaveBeenCalled();
    // Another texture than the area's is shown as it is.
    controller.sync([own], { activeModelId: 'm1', textureId: 't2', highlight });
    await controller.idle();
    expect(scene.switchOtherTexture).toHaveBeenLastCalledWith('m1', 't2');
    expect(scene.applyMaskToMainTexture).toHaveBeenCalledTimes(3);
  });

  it('#268 "Zaměřit oblast": flies back to the highlighted area after the queued operations; false without one', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    controller.sync([model], { activeModelId: 'm1', textureId: 't1' });
    expect(await controller.focusSelectedArea()).toBe(false);
    expect(scene.focusArea).not.toHaveBeenCalled();

    controller.sync([model], {
      activeModelId: 'm1',
      textureId: 't1',
      highlight: { textureId: 't1', color: '#ff0000' },
    });
    expect(await controller.focusSelectedArea()).toBe(true);
    expect(scene.focusArea).toHaveBeenCalledWith('m1', 't1', '#ff0000');
    // After the highlight it belongs to, not before (the focus is computed with it).
    expect(scene.applyMaskToMainTexture.mock.invocationCallOrder[0]).toBeLessThan(
      scene.focusArea.mock.invocationCallOrder[0]!,
    );
    scene.focusArea.mockReturnValueOnce(false);
    expect(await controller.focusArea()).toBe(false);

    // The focus settles after its highlight: the button waits for it (DEVCR-268 m1).
    let settled = false;
    scene.areaFocusSettled.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      settled = true;
    });
    scene.focusArea.mockImplementationOnce(() => settled);
    expect(await controller.focusSelectedArea()).toBe(true);

    controller.sync([model], { activeModelId: 'm1', textureId: 't1' });
    expect(await controller.focusSelectedArea()).toBe(false);
    expect(scene.focusArea).toHaveBeenCalledTimes(3);
    expect(controller.getLastAreaFocus()).toBeNull();
  });

  it('"Zaměřit oblast" of a result without an answer flies to the correct area', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const correctArea = { textureId: 't1', color: '#00ff00' };
    controller.sync([model], { activeModelId: 'm1', textureId: 't1', correctArea });
    expect(await controller.focusSelectedArea()).toBe(true);
    expect(scene.focusArea).toHaveBeenCalledWith('m1', 't1', '#00ff00');
  });

  it('M3-6: outlines the correct area of a result, with or without a selected area, and drops it again', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const correctArea = { textureId: 't1', color: '#00ff00' };
    controller.sync([model], { activeModelId: 'm1', textureId: 't1', correctArea });
    controller.sync([model], {
      activeModelId: 'm1',
      textureId: 't1',
      highlight: { textureId: 't1', color: '#ff0000' },
      correctArea,
    });
    controller.sync([model], { activeModelId: 'm1', textureId: 't1' });
    await controller.idle();

    expect(scene.applyMaskToMainTexture).toHaveBeenNthCalledWith(1, 'm1', null, null, 0.5, { correct: correctArea });
    expect(scene.applyMaskToMainTexture).toHaveBeenNthCalledWith(2, 'm1', 't1', '#ff0000', 0.5, {
      correct: correctArea,
    });
    expect(scene.applyMaskToMainTexture).toHaveBeenCalledTimes(2);
    // Both gone: back to the plain texture instead of a stale outline.
    expect(scene.switchOtherTexture).toHaveBeenLastCalledWith('m1', 't1');
  });

  it('#251: a quiz draws highlights on the shown areas texture (base "shown"), others on the main texture', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const correctArea = { textureId: 't1', color: '#00ff00' };
    controller.sync([model], {
      activeModelId: 'm1',
      textureId: 't1',
      highlight: { textureId: 't1', color: '#ff0000' },
      highlightOn: 'shown',
    });
    controller.sync([model], {
      activeModelId: 'm1',
      textureId: 't1',
      highlight: { textureId: 't1', color: '#ff0000' },
      correctArea,
      highlightOn: 'shown',
    });
    await controller.idle();
    controller.setMaskOpacity(0.8, { modelId: 'm1', textureId: 't1', color: '#ff0000' });
    await controller.idle();

    expect(scene.applyMaskToMainTexture).toHaveBeenNthCalledWith(1, 'm1', 't1', '#ff0000', 0.5, { base: 'shown' });
    expect(scene.applyMaskToMainTexture).toHaveBeenNthCalledWith(2, 'm1', 't1', '#ff0000', 0.5, {
      correct: correctArea,
      base: 'shown',
    });
    expect(scene.applyMaskToMainTexture).toHaveBeenNthCalledWith(3, 'm1', 't1', '#ff0000', 0.8, {
      correct: correctArea,
      base: 'shown',
      keepView: true,
    });
  });

  it('#476: never asks for a highlight or correct area whose texture is not on the active model', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const other = { id: 'm2', url: '/m2.glb', mainTextureUrl: '/main2.png', textures: [{ id: 't2', url: '/t2.png' }] };
    const stale = { textureId: 't1', color: '#ff0000' };
    controller.sync([model, other], { activeModelId: 'm1', highlight: stale });
    await controller.idle();
    expect(scene.applyMaskToMainTexture).toHaveBeenCalledTimes(1);

    // Another model with the previous model's area still in the selection (a host that kept it): its mask texture is
    // not on that model, so the scene is not asked (TextureManager would log "Mask texture not found").
    controller.sync([model, other], { activeModelId: 'm2', highlight: stale, correctArea: stale });
    await controller.idle();
    expect(scene.showModelById).toHaveBeenLastCalledWith('m2', expect.any(AbortSignal), expect.any(Promise));
    expect(scene.applyMaskToMainTexture).toHaveBeenCalledTimes(1);
    expect(await controller.focusSelectedArea()).toBe(false);

    // The new model's own area is highlighted as usual.
    controller.sync([model, other], { activeModelId: 'm2', highlight: { textureId: 't2', color: '#00ff00' } });
    await controller.idle();
    expect(scene.applyMaskToMainTexture).toHaveBeenLastCalledWith('m2', 't2', '#00ff00', 0.5);
  });

  it('cancels the download of a model removed while it is loading', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    let finish: () => void = () => undefined;
    scene.showModelById.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => (finish = () => resolve(undefined))),
    );

    controller.sync([model], { activeModelId: 'm1' });
    await vi.waitFor(() => expect(scene.showModelById).toHaveBeenCalled());
    controller.sync([], { activeModelId: null });
    finish();
    await controller.idle();

    expect((scene.showModelById.mock.calls[0] as unknown[])[1]).toHaveProperty('aborted', true);
    expect(scene.removeModel).toHaveBeenCalledWith('m1');
  });

  it('M2-6: a new version under the same id (same URLs) is loaded again, shown and highlighted again', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const highlight = { textureId: 't1', color: '#ff0000' };

    controller.sync([{ ...model, version: 1 }], { activeModelId: 'm1', highlight });
    await controller.idle();
    controller.sync([{ ...model, version: 1 }], { activeModelId: 'm1', highlight });
    await controller.idle();
    expect(scene.loadModel).toHaveBeenCalledTimes(1);

    controller.sync([{ ...model, version: 2 }], { activeModelId: 'm1', highlight });
    await controller.idle();

    expect(scene.removeModel).toHaveBeenCalledWith('m1');
    expect(scene.loadModel).toHaveBeenCalledTimes(2);
    expect(scene.addMainTexture).toHaveBeenCalledTimes(2);
    expect(scene.addOtherTexture).toHaveBeenCalledTimes(2);
    expect(scene.showModelById).toHaveBeenCalledTimes(2);
    expect(scene.applyMaskToMainTexture).toHaveBeenCalledTimes(2);
    // Order: the old model goes, the new one is registered and shown, then highlighted.
    expect(scene.removeModel.mock.invocationCallOrder[0]).toBeLessThan(scene.loadModel.mock.invocationCallOrder[1]!);
    expect(scene.showModelById.mock.invocationCallOrder[1]).toBeLessThan(
      scene.applyMaskToMainTexture.mock.invocationCallOrder[1]!,
    );
  });
});

describe('switching away from a model whose download hangs', () => {
  const a = { id: 'a', url: '/a.glb', mainTextureUrl: '/a.png', textures: [{ id: 'ta', url: '/ta.png' }] };
  const b = { id: 'b', url: '/b.glb', mainTextureUrl: '/b.png', textures: [{ id: 'tb', url: '/tb.png' }] };

  /** A download with no answer: it ends only when its signal aborts it. */
  const unanswered = (signal: AbortSignal) =>
    new Promise<undefined>((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')));
    });

  /** `hangs` names the files of `b` that get no answer until `answer()`; `asked` lists the textures asked for. */
  async function reader(hangs?: 'model' | 'main' | 'areas') {
    const onError = vi.fn();
    const onTextureLoaded = vi.fn();
    const scene = sceneMock();
    const controller = new ViewerController({ onError, onTextureLoaded }, () => scene as unknown as ThreeJSScene);
    await controller.init(document.createElement('canvas'));
    const asked: string[] = [];
    const shown: string[] = [];
    let hanging = true;
    let waiting = false;
    const file = (kind: 'model' | 'main' | 'areas', id: string, signal: AbortSignal) => {
      if (!hanging || id !== 'b' || kind !== hangs) return Promise.resolve(undefined);
      waiting = true;
      return unanswered(signal);
    };
    scene.showModelById.mockImplementation((async (id: string, signal: AbortSignal, textures?: Promise<unknown>) => {
      await file('model', id, signal);
      await textures;
      signal.throwIfAborted();
      shown.push(id);
    }) as never);
    scene.addMainTexture.mockImplementation((async (url: string, id: string, signal: AbortSignal) => {
      asked.push(url);
      await file('main', id, signal);
    }) as never);
    scene.addOtherTexture.mockImplementation((async (url: string, _t: string, id: string, signal: AbortSignal) => {
      asked.push(url);
      await file('areas', id, signal);
    }) as never);
    return {
      controller,
      scene,
      asked,
      shown,
      onError,
      onTextureLoaded,
      waits: () => vi.waitFor(() => expect(waiting).toBe(true)),
      answer: () => (hanging = false),
    };
  }

  it.each(['model', 'main', 'areas'] as const)('(%s file) shows the other model at once', async (hangs) => {
    const { controller, shown, onError, onTextureLoaded, waits } = await reader(hangs);
    controller.sync([a, b], { activeModelId: 'b' });
    await waits();

    controller.sync([a, b], { activeModelId: 'a' });
    await controller.idle();

    expect(shown).toEqual(['a']);
    expect(onError).not.toHaveBeenCalled();
    if (hangs !== 'model') expect(onTextureLoaded).not.toHaveBeenCalledWith(`/${hangs === 'main' ? 'b' : 'tb'}.png`);
  });

  it.each(['model', 'main', 'areas'] as const)(
    'opened on the other model, its %s file does not keep this one from showing',
    async (hangs) => {
      const { controller, asked, shown } = await reader(hangs);
      controller.sync([a, b], { activeModelId: 'a' });
      await controller.idle();

      expect(asked).toEqual(['/a.png', '/ta.png']);
      expect(shown).toEqual(['a']);
    },
  );

  it('asks for the textures of a model when it is opened, all at once and before it is shown', async () => {
    const { controller, asked, shown, waits } = await reader('main');
    controller.sync([a, b], { activeModelId: 'a' });
    await controller.idle();
    asked.length = 0;

    controller.sync([a, b], { activeModelId: 'b' });
    await waits();

    expect(asked).toEqual(['/b.png', '/tb.png']);
    expect(shown).toEqual(['a']);
  });

  it('a texture removed before its model was ever opened is not asked for', async () => {
    const { controller, asked } = await reader('main');
    controller.sync([a, b], { activeModelId: 'a' });
    controller.sync([a, { ...b, mainTextureUrl: null }], { activeModelId: 'a' });
    asked.length = 0;
    controller.sync([a, { ...b, mainTextureUrl: null }], { activeModelId: 'b' });
    await controller.idle();

    expect(asked).toEqual(['/tb.png']);
  });

  it.each(['model', 'main'] as const)('the same model asked for again aborts nothing (%s file)', async (hangs) => {
    const { controller, scene, waits } = await reader(hangs);
    controller.sync([a, b], { activeModelId: 'b' });
    await waits();

    controller.sync([{ ...a }, { ...b }], { activeModelId: 'b' });

    const load = hangs === 'model' ? scene.showModelById : scene.addMainTexture;
    const signal = (load.mock.calls[0] as unknown[]).find((arg) => arg instanceof AbortSignal) as AbortSignal;
    expect(signal.aborted).toBe(false);
  });

  it.each([
    ['main', ['/b.png']],
    ['areas', ['/tb.png']],
  ] as const)('(%s file) loads what was left out when the model is opened again', async (hangs, missing) => {
    const { controller, asked, shown, waits, answer } = await reader(hangs);
    controller.sync([a, b], { activeModelId: 'b' });
    await waits();
    controller.sync([a, b], { activeModelId: 'a' });
    await controller.idle();
    answer();
    asked.length = 0;

    controller.sync([a, b], { activeModelId: 'b' });
    await controller.idle();

    expect(asked).toEqual(missing);
    expect(shown).toEqual(['a', 'b']);
    // Loaded now, so not asked for a third time.
    controller.sync([a, b], { activeModelId: 'a' });
    controller.sync([a, b], { activeModelId: 'b' });
    await controller.idle();
    expect(asked).toEqual(missing);
  });

  it('a texture removed or replaced while its model was left is not loaded in its old form', async () => {
    const { controller, asked, waits, answer } = await reader('main');
    controller.sync([a, b], { activeModelId: 'b' });
    await waits();
    controller.sync([a, b], { activeModelId: 'a' });
    await controller.idle();
    answer();
    asked.length = 0;

    const changed = { ...b, mainTextureUrl: '/b2.png', textures: [] };
    controller.sync([a, changed], { activeModelId: 'a' });
    controller.sync([a, changed], { activeModelId: 'b' });
    await controller.idle();

    expect(asked).toEqual(['/b2.png']);
  });

  it('a texture changed on a model that is not on screen waits until that model is opened', async () => {
    const { controller, asked } = await reader();
    const changed = { ...b, mainTextureUrl: '/b2.png', textures: [{ id: 'tb', url: '/tb2.png' }] };
    controller.sync([a, b], { activeModelId: 'a' });
    controller.sync([a, changed], { activeModelId: 'a' });
    await controller.idle();
    expect(asked).toEqual(['/a.png', '/ta.png']);

    asked.length = 0;
    controller.sync([a, changed], { activeModelId: 'b' });
    await controller.idle();
    expect(asked).toEqual(['/b2.png', '/tb2.png']);
  });

  it('a texture that failed is not asked for again each time its model is opened', async () => {
    const { controller, scene, asked } = await reader();
    scene.addMainTexture.mockImplementation((async (url: string) => {
      asked.push(url);
      if (url === '/b.png') throw new Error('500');
    }) as never);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const activeModelId of ['b', 'a', 'b']) {
      controller.sync([a, b], { activeModelId });
      await controller.idle();
    }

    expect(asked.filter((url) => url === '/b.png')).toHaveLength(1);
  });

  it.each([
    ['removed', [], ['/b.png', '/tb.png']],
    ['replaced by a version without it', [{ ...b, version: 2, mainTextureUrl: null }], ['/tb.png']],
  ])('nothing stays noted of a model that was %s', async (_, between, expected) => {
    const { controller, asked } = await reader();
    controller.sync([a, b], { activeModelId: 'a' });
    controller.sync([a, ...between], { activeModelId: 'a' });
    await controller.idle();
    asked.length = 0;
    const back = between.length ? between : [b];
    controller.sync([a, ...back], { activeModelId: 'b' });
    await controller.idle();

    expect(asked).toEqual(expected);
  });

  it('a removed and re-added model has only its new textures', async () => {
    const { controller, asked } = await reader();
    controller.sync([a, b], { activeModelId: 'a' });
    controller.sync([a], { activeModelId: 'a' });
    await controller.idle();
    controller.sync([a, { ...b, mainTextureUrl: null }], { activeModelId: 'a' });
    asked.length = 0;
    controller.sync([a, { ...b, mainTextureUrl: null }], { activeModelId: 'b' });
    await controller.idle();

    expect(asked).toEqual(['/tb.png']);
  });

  it('an area texture removed before its model was ever opened is not asked for', async () => {
    const { controller, asked } = await reader();
    controller.sync([a, b], { activeModelId: 'a' });
    controller.sync([a, { ...b, textures: [] }], { activeModelId: 'a' });
    asked.length = 0;
    controller.sync([a, { ...b, textures: [] }], { activeModelId: 'b' });
    await controller.idle();

    expect(asked).toEqual(['/b.png']);
  });

  it('a texture changed as its model is opened is asked for once, like the others', async () => {
    const { controller, asked } = await reader();
    controller.sync([a, b], { activeModelId: 'a' });
    await controller.idle();
    asked.length = 0;

    controller.sync([a, { ...b, mainTextureUrl: '/b2.png' }], { activeModelId: 'b' });
    await controller.idle();

    expect(asked).toEqual(['/b2.png', '/tb.png']);
  });

  it('a texture that arrives although its model was left is not downloaded again', async () => {
    const { controller, scene, asked, onTextureLoaded } = await reader();
    let decoded!: () => void;
    scene.addMainTexture.mockImplementation((async (url: string) => {
      asked.push(url);
      if (url === '/b.png') await new Promise<void>((resolve) => (decoded = resolve));
    }) as never);
    controller.sync([a, b], { activeModelId: 'b' });
    await vi.waitFor(() => expect(asked).toContain('/b.png'));
    for (const activeModelId of ['a', 'b']) controller.sync([a, b], { activeModelId });
    decoded();
    await controller.idle();

    expect(asked.filter((url) => url === '/b.png')).toHaveLength(1);
    expect(onTextureLoaded.mock.calls.filter(([url]) => url === '/b.png')).toHaveLength(1);
  });

  it('a texture added while the model is being shown is asked for after it', async () => {
    const { controller, asked, waits } = await reader('model');
    controller.sync([a, b], { activeModelId: 'b' });
    await waits();

    controller.sync([a, { ...b, mainTextureUrl: '/b2.png' }], { activeModelId: 'b' });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(asked).not.toContain('/b2.png');
  });

  it('the cancel button still leaves nothing to download until another model is asked for', async () => {
    const { controller, asked, shown, waits } = await reader('main');
    controller.sync([a, b], { activeModelId: 'b' });
    await waits();
    controller.cancelLoading();
    await controller.idle();
    asked.length = 0;

    controller.sync([a, b], { activeModelId: 'b', textureId: 'tb' });
    await controller.idle();

    expect(asked).toEqual([]);
    expect(shown).toEqual([]);
  });

  it('reports a failed drawing of the correct area under a key that names it', async () => {
    const { controller, scene, onError } = await reader('model');
    scene.applyMaskToMainTexture.mockRejectedValueOnce(new Error('worker'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await controller.applyMaskToMainTexture('a', null, null, undefined, {
      correct: { textureId: 'ta', color: '#00ff00' },
    });

    expect(onError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ highlight: '::ta:#00ff00' }));
  });
});

describe('failed operations are logged (#295)', () => {
  const failing = (quietErrors?: boolean) => {
    const onError = vi.fn();
    const controller = new ViewerController({ onError, quietErrors }, () => {
      const scene = sceneMock();
      scene.showModelById.mockRejectedValue(new Error('boom'));
      return scene as unknown as ThreeJSScene;
    });
    return { controller, onError };
  };

  it('by default as console.error, as for every host', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const { controller, onError } = failing();
    await controller.init(document.createElement('canvas'));
    await controller.showModel('m');
    expect(error).toHaveBeenCalledTimes(1);
    expect(debug).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('with quietErrors only at debug level (the host handles the error), still reported to onError', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    const { controller, onError } = failing(true);
    await controller.init(document.createElement('canvas'));
    await controller.showModel('m');
    expect(error).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });
});

// #286 area callouts: anchors wait for the model and its textures (the queued loads) but never hold the queue back.
describe('#286 ViewerController callouts', () => {
  it('computes the anchors after the queued loads, in a call of its own that does not join the queue', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    let finishAnchors: (value: unknown[]) => void = () => undefined;
    scene.computeAreaAnchors.mockImplementation(() => new Promise((resolve) => (finishAnchors = resolve)));

    void controller.loadModel('/m.glb', 'm', true, null);
    const areas = [{ key: 'a', color: '#ff0000' }];
    const signal = new AbortController().signal;
    const anchors = controller.computeAreaAnchors('m', 'mask', areas, signal);
    await vi.waitFor(() => expect(scene.computeAreaAnchors).toHaveBeenCalledTimes(1));
    expect(scene.loadModel.mock.invocationCallOrder[0]).toBeLessThan(
      scene.computeAreaAnchors.mock.invocationCallOrder[0]!,
    );
    expect(scene.computeAreaAnchors).toHaveBeenCalledWith('m', 'mask', areas, signal);

    // The anchors are still being computed: a highlight is not held back by them.
    await controller.applyMaskToMainTexture('m', 'mask', '#ff0000');
    expect(scene.applyMaskToMainTexture).toHaveBeenCalledTimes(1);
    finishAnchors([{ key: 'a' }]);
    expect(await anchors).toEqual([{ key: 'a' }]);
  });

  it('an already cancelled request, or a disposed controller, computes nothing', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const abort = new AbortController();
    abort.abort();
    expect(await controller.computeAreaAnchors('m', 'mask', [], abort.signal)).toBeNull();
    expect(instances[0]!.computeAreaAnchors).not.toHaveBeenCalled();
    controller.dispose();
    expect(await controller.computeAreaAnchors('m', 'mask', [])).toBeNull();
  });

  it('forwards tracking, the selection and clearing to the scene; without a scene they are no-ops', async () => {
    const { controller, instances } = controllerWithMocks();
    controller.setCalloutSelected('a');
    controller.clearCallouts();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const onFrame = vi.fn();
    controller.setCallouts('m', [], onFrame);
    controller.setCalloutSelected('a');
    controller.clearCallouts();
    expect(scene.setCallouts).toHaveBeenCalledWith('m', [], onFrame);
    expect(scene.setCalloutSelected).toHaveBeenCalledWith('a');
    expect(scene.clearCallouts).toHaveBeenCalledTimes(1);
  });
});

describe('#455 the areas texture mode', () => {
  it('goes to the scene at once, not behind queued downloads, and a scene made by a later init gets it too', async () => {
    const { controller, instances } = controllerWithMocks();
    const canvas = document.createElement('canvas');
    await controller.init(canvas);
    // A download that never ends holds the queue.
    instances[0]!.showModelById.mockImplementation(() => new Promise(() => undefined));
    controller.sync([{ id: 'm1', url: '/m1.glb' }], { activeModelId: 'm1' });
    controller.setPartsTextureMode('over-main');
    expect(instances[0]!.setPartsTextureMode).toHaveBeenCalledWith('over-main');

    void controller.init(canvas);
    expect(instances[1]!.setPartsTextureMode).toHaveBeenCalledWith('over-main');
    controller.dispose();
    expect(() => controller.setPartsTextureMode('as-is')).not.toThrow();
  });
});

it('#787 a new file of a texture not shown, or of another model, switches no texture (a highlight stays)', async () => {
  const { controller, instances } = controllerWithMocks();
  await controller.init(document.createElement('canvas'));
  const scene = instances[0]!;
  const models = (other: string, second: string) => [
    {
      id: 'm1',
      url: '/m1',
      textures: [
        { id: 't1', url: '/t1' },
        { id: 't2', url: other },
      ],
    },
    { id: 'm2', url: '/m2', textures: [{ id: 't1', url: second }] },
  ];
  const selection = { activeModelId: 'm1', textureId: 't1' };
  controller.sync(models('/t2', '/s1'), selection);
  await controller.idle();
  scene.switchOtherTexture.mockClear();

  controller.sync(models('/t2b', '/s1b'), selection);
  await controller.idle();

  // The one on screen stays until its new file is there (#805); the other model's goes at once.
  expect(scene.removeOtherTexture.mock.calls).toEqual([['m2', 't1']]);
  expect(scene.switchOtherTexture).not.toHaveBeenCalled();
});

it.each([
  ['its areas texture', '/main', '/t1b'],
  ['the main texture', '/main2', '/t1'],
])('#787 a result’s correct area is drawn again after a new file of %s', async (_name, main, areas) => {
  const { controller, instances } = controllerWithMocks();
  await controller.init(document.createElement('canvas'));
  const scene = instances[0]!;
  const models = (mainTextureUrl: string, url: string) => [
    { id: 'm1', url: '/m1', mainTextureUrl, textures: [{ id: 't1', url }] },
  ];
  const selection = { activeModelId: 'm1', textureId: null, correctArea: { textureId: 't1', color: '#00ff00' } };
  controller.sync(models('/main', '/t1'), selection);
  await controller.idle();
  scene.applyMaskToMainTexture.mockClear();

  controller.sync(models(main, areas), selection);
  await controller.idle();

  expect(scene.applyMaskToMainTexture).toHaveBeenCalledTimes(1);
  // The same area from a new file: the camera stays where the user has it.
  expect(options(scene.applyMaskToMainTexture)?.keepView).toBe(true);
});

it.each([
  ['area', 'highlight'],
  ['correct area', 'correctArea'],
] as const)('#787 another %s asked for along with the new file is flown to', async (_name, field) => {
  const { controller, instances } = controllerWithMocks();
  await controller.init(document.createElement('canvas'));
  const scene = instances[0]!;
  const models = (url: string) => [{ id: 'm1', url: '/m1', mainTextureUrl: '/main', textures: [{ id: 't1', url }] }];
  const selection = (color: string) => ({
    activeModelId: 'm1',
    textureId: null,
    [field]: { textureId: 't1', color },
  });
  controller.sync(models('/t1'), selection('#ff0000'));
  await controller.idle();
  scene.applyMaskToMainTexture.mockClear();

  controller.sync(models('/t1b'), selection('#0000ff'));
  await controller.idle();

  expect(scene.applyMaskToMainTexture).toHaveBeenCalledTimes(1);
  expect(options(scene.applyMaskToMainTexture)?.keepView).toBeUndefined();
});

describe('ViewerController.sync: a texture whose load failed (#808)', () => {
  const model = {
    id: 'm1',
    url: '/m1.glb',
    mainTextureUrl: '/main.png',
    textures: [
      { id: 't1', url: '/t1.png' },
      { id: 't2', url: '/t2.png' },
    ],
  };

  it.each([
    ['another texture', 't1', 't2'],
    ['the main texture', null, 't2'],
  ])('%s is asked for again when it is chosen again, and only then', async (_, failed, other) => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const add = vi.fn(async (url: string) => {
      if (url === (failed ? '/t1.png' : '/main.png')) throw new Error('500');
    });
    Object.assign(scene, failed ? { addOtherTexture: add } : { addMainTexture: add });
    const calls = () => add.mock.calls.filter((call) => call[0] === (failed ? '/t1.png' : '/main.png')).length;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const choose = async (textureId: string | null) => {
      controller.sync([model], { activeModelId: 'm1', textureId });
      await controller.idle();
    };

    await choose(failed);
    expect(calls()).toBe(1);
    await choose(failed);
    await choose(other);
    expect(calls()).toBe(1);
    await choose(failed);
    expect(calls()).toBe(2);
    await choose(failed);
    expect(calls()).toBe(2);
  });
});

describe('#1010 which areas are drawn again', () => {
  const red = { textureId: 't1', color: '#ff0000' };
  const green = { textureId: 't1', color: '#00ff00' };
  const blue = { textureId: 't1', color: '#0000ff' };
  const result = (highlight: typeof red | null) => ({ activeModelId: 'm1', highlight, correctArea: green });

  async function opened() {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const sync = async (...args: Parameters<ViewerController['sync']>) => {
      controller.sync(...args);
      await controller.idle();
    };
    return { scene, sync };
  }

  it('a correct area is drawn again when only the highlight changes, also when it goes', async () => {
    const { scene, sync } = await opened();
    const models = [{ id: 'm1', url: '/m1', mainTextureUrl: '/main', textures: [{ id: 't1', url: '/t1' }] }];
    await sync(models, result(red));
    scene.applyMaskToMainTexture.mockClear();
    scene.switchToMainTexture.mockClear();

    await sync(models, result(blue));
    await sync(models, result(null));

    expect(scene.applyMaskToMainTexture.mock.calls).toEqual([
      ['m1', 't1', '#0000ff', 0.5, { correct: green }],
      ['m1', null, null, 0.5, { correct: green }],
    ]);
    expect(scene.switchToMainTexture).not.toHaveBeenCalled();
  });

  it('a new file of a texture no area uses draws and switches nothing, and the old file stays until then', async () => {
    const { scene, sync } = await opened();
    const models = (url: string) => [
      {
        id: 'm1',
        url: '/m1',
        mainTextureUrl: '/main',
        textures: [
          { id: 't1', url: '/t1' },
          { id: 't2', url },
        ],
      },
    ];
    await sync(models('/t2'), result(red));
    scene.applyMaskToMainTexture.mockClear();
    scene.addOtherTexture.mockClear();

    await sync(models('/t2b'), result(red));

    expect(scene.addOtherTexture).toHaveBeenCalledExactlyOnceWith('/t2b', 't2', 'm1', expect.any(AbortSignal));
    expect(scene.removeOtherTexture).not.toHaveBeenCalled();
    expect(scene.applyMaskToMainTexture).not.toHaveBeenCalled();
    expect(scene.switchToMainTexture).not.toHaveBeenCalled();
    expect(scene.switchOtherTexture).not.toHaveBeenCalled();
  });

  it('a new file of the texture of an area that a chosen texture has taken off the screen draws nothing', async () => {
    const { controller, instances } = controllerWithMocks();
    await controller.init(document.createElement('canvas'));
    const scene = instances[0]!;
    const models = (url: string) => [{ id: 'm1', url: '/m1', mainTextureUrl: '/main', textures: [{ id: 't1', url }] }];
    controller.sync(models('/t1'), result(red));
    await controller.switchToMainTexture('m1');
    scene.applyMaskToMainTexture.mockClear();

    controller.sync(models('/t1b'), result(red));
    await controller.idle();

    expect(scene.addOtherTexture).toHaveBeenLastCalledWith('/t1b', 't1', 'm1', expect.any(AbortSignal));
    expect(scene.applyMaskToMainTexture).not.toHaveBeenCalled();
  });
});
