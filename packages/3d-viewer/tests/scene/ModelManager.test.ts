import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ModelManager, type ModelSource } from '../../src/scene/ModelManager';
import { Model } from '../../src/scene/Model';

// Ported from the old core/ModelManager.test.ts (8 tests). The old manager wrapped the download in a blob: URL and
// let the loader fetch it again; the port parses the downloaded bytes directly, so the "object URL" assertions became
// assertions on the cached bytes.

type Internals = {
  models: Model[];
  currentModel: Model | null;
  modelSourceCache: Map<string, ModelSource>;
  isGltfFormat(data: ArrayBuffer): boolean;
  fetchModelData(
    src: string,
    auth: Record<string, string>,
    signal?: AbortSignal,
    onProgress?: unknown,
  ): Promise<ArrayBuffer>;
  getOrCreateModelSource(
    model: Model,
    auth: Record<string, string>,
    signal?: AbortSignal,
    onProgress?: unknown,
  ): Promise<ModelSource>;
  loadObjModel(
    model: Model,
    auth: Record<string, string>,
    source: ModelSource,
    onProgress?: unknown,
  ): Promise<THREE.Object3D>;
  loadGltfModel(
    model: Model,
    auth: Record<string, string>,
    source: ModelSource,
    onProgress?: unknown,
  ): Promise<THREE.Object3D>;
  createObjLoader(auth: Record<string, string>): unknown;
  createGltfLoader(auth: Record<string, string>): unknown;
};
const internals = (manager: ModelManager) => manager as unknown as Internals;
const source = (src: string, isGltf = false): ModelSource => ({ src, data: new ArrayBuffer(4), isGltf });

describe('ModelManager', () => {
  it('loads models, updates question links and replaces source for existing models', async () => {
    const manager = new ModelManager(null);

    await manager.loadModel('/models/femur.glb', 'model-1', true, 'q-1');
    await manager.loadModel('/models/femur.glb', 'model-1', true, 'q-2');
    await manager.loadModel('/models/femur-v2.glb', 'model-1', true, null);

    const model = manager.findModel('model-1');
    expect(model?.model).toBe('/models/femur-v2.glb');
    expect(model?.questions).toEqual(['q-1', 'q-2']);
    expect(manager.getAllModels()).toHaveLength(1);
  });

  it('shows models using cached prepared source and updates scene state', async () => {
    const scene = { add: vi.fn(), remove: vi.fn(), children: [] } as unknown as THREE.Scene;
    const manager = new ModelManager(scene);

    await manager.loadModel('/models/main.glb', 'main', true, null);
    await manager.loadModel('/models/secondary.glb', 'secondary', false, null);
    const mainModel = manager.findModel('main')!;
    const secondary = manager.findModel('secondary')!;
    mainModel.modelLoader = new THREE.Group();
    internals(manager).currentModel = mainModel;

    vi.spyOn(internals(manager), 'getOrCreateModelSource').mockResolvedValue(source('/models/secondary.glb', true));
    const loaded = new THREE.Group();
    vi.spyOn(internals(manager), 'loadGltfModel').mockResolvedValue(loaded);

    const centerCamera = vi.fn();
    const result = await manager.showModelById('secondary', centerCamera, { Authorization: 'Bearer token' });

    expect(result.model).toBe(secondary);
    expect(secondary.modelLoader).toBe(loaded);
    expect(scene.remove).toHaveBeenCalledWith(mainModel.modelLoader);
    expect(scene.add).toHaveBeenCalledWith(loaded);
    expect(centerCamera).toHaveBeenCalledWith(secondary);
    expect(manager.getCurrentModel()).toBe(secondary);
  });

  it('removes models from scene and list while clearing cached sources', async () => {
    const scene = { remove: vi.fn() } as unknown as THREE.Scene;
    const manager = new ModelManager(scene);
    await manager.loadModel('/models/model.obj', 'model-1', true, null);
    const model = manager.findModel('model-1')!;
    model.modelLoader = new THREE.Group();

    internals(manager).modelSourceCache.set('model-1', source(model.model));
    const disposeObject = vi.fn();
    const loader = model.modelLoader;

    await manager.removeModel('model-1', disposeObject);
    manager.removeFromList('model-1');

    expect(disposeObject).toHaveBeenCalledWith(loader);
    expect(scene.remove).toHaveBeenCalledWith(loader);
    expect(internals(manager).modelSourceCache.has('model-1')).toBe(false);
    expect(manager.findModel('model-1')).toBeNull();
  });

  it('detects gltf data and clears all models and cached sources', () => {
    const manager = new ModelManager(null);
    const model = new Model('model-1', '/models/model.glb');
    const dispose = vi.spyOn(model, 'dispose');
    internals(manager).models = [model];
    internals(manager).currentModel = model;
    internals(manager).modelSourceCache.set('model-1', source(model.model, true));

    const glbBytes = Uint8Array.from([0x67, 0x6c, 0x54, 0x46]).buffer;
    const jsonBytes = new TextEncoder().encode('{"asset":{"version":"2.0"}}').buffer;

    expect(internals(manager).isGltfFormat(glbBytes)).toBe(true);
    expect(internals(manager).isGltfFormat(jsonBytes)).toBe(true);
    expect(internals(manager).isGltfFormat(new ArrayBuffer(0))).toBe(false);

    manager.clear();

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(internals(manager).modelSourceCache.size).toBe(0);
    expect(manager.getAllModels()).toEqual([]);
    expect(manager.getCurrentModel()).toBeNull();
  });

  it('loads obj and gltf models, reports progress and propagates loader failures', async () => {
    const manager = new ModelManager(new THREE.Scene());
    const model = new Model('model-1', '/models/model.obj');
    const texture = new THREE.Texture();
    model.setMainTexture('/textures/main.png', texture);
    const progress = vi.fn();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    vi.spyOn(internals(manager), 'createObjLoader').mockReturnValue({
      parse: () => {
        const group = new THREE.Group();
        group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
        return group;
      },
    });

    const obj = await internals(manager).loadObjModel(model, {}, source('/models/model.obj'), progress);
    expect(obj).toBeInstanceOf(THREE.Group);
    // The main texture is applied to the freshly parsed object.
    expect((obj.children[0] as THREE.Mesh).material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(progress).toHaveBeenCalledWith(50, 'parsing-model');
    expect(progress).toHaveBeenCalledWith(100, 'model-loaded');

    const gltfModel = new Model('model-2', '/models/model.glb');
    gltfModel.setMainTexture('/textures/main.png', texture);
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const centerSpy = vi.spyOn(geometry, 'center');
    vi.spyOn(internals(manager), 'createGltfLoader').mockReturnValue({
      parse: (_data: ArrayBuffer, _path: string, onLoad: (gltf: { scene: THREE.Group }) => void) => {
        const group = new THREE.Group();
        group.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()));
        onLoad({ scene: group });
      },
    });

    await internals(manager).loadGltfModel(gltfModel, {}, source('/models/model.glb', true), progress);
    expect(centerSpy).toHaveBeenCalledTimes(1);

    vi.spyOn(internals(manager), 'createObjLoader').mockReturnValue({
      parse: () => {
        throw new Error('obj failed');
      },
    });
    await expect(internals(manager).loadObjModel(model, {}, source('/x.obj'), progress)).rejects.toThrow('obj failed');

    vi.spyOn(internals(manager), 'createGltfLoader').mockReturnValue({
      parse: (_d: ArrayBuffer, _p: string, _onLoad: unknown, onError: (err: Error) => void) =>
        onError(new Error('gltf failed')),
    });
    await expect(internals(manager).loadGltfModel(gltfModel, {}, source('/x.glb', true), progress)).rejects.toThrow(
      'gltf failed',
    );
    expect(progress).toHaveBeenCalledWith(0, 'error');
    expect(error).toHaveBeenCalled();
  });

  it('fetches model data with and without streamed content length and caches prepared sources', async () => {
    const manager = new ModelManager(null);
    const progress = vi.fn();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 401, statusText: 'Unauthorized' })
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => null },
        body: null,
        arrayBuffer: async () => new TextEncoder().encode('plain-data').buffer,
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => '8' },
        body: {
          getReader: () => ({
            read: vi
              .fn()
              .mockResolvedValueOnce({ done: false, value: Uint8Array.from([1, 2, 3, 4]) })
              .mockResolvedValueOnce({ done: false, value: Uint8Array.from([5, 6, 7, 8]) })
              .mockResolvedValueOnce({ done: true, value: undefined }),
          }),
        },
      });
    vi.stubGlobal('fetch', fetchMock);

    await expect(internals(manager).fetchModelData('/models/forbidden.glb', {}, undefined, progress)).rejects.toThrow(
      'Failed to download /models/forbidden.glb: 401 Unauthorized',
    );

    const noLength = await internals(manager).fetchModelData('/models/plain.glb', {}, undefined, progress);
    expect(Array.from(new Uint8Array(noLength))).toEqual(Array.from(new TextEncoder().encode('plain-data')));
    expect(progress).toHaveBeenCalledWith(-1, 'downloading-model');

    const streamed = await internals(manager).fetchModelData('/models/streamed.glb', {}, undefined, progress);
    expect(Array.from(new Uint8Array(streamed))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(progress).toHaveBeenCalledWith(25, 'downloading-model');
    expect(progress).toHaveBeenCalledWith(50, 'downloading-model');

    const model = new Model('model-1', '/models/main.glb');
    const fetchModelData = vi
      .spyOn(internals(manager), 'fetchModelData')
      .mockResolvedValue(new TextEncoder().encode('glTF').buffer);

    const first = await internals(manager).getOrCreateModelSource(model, {}, undefined, progress);
    const cached = await internals(manager).getOrCreateModelSource(model, {}, undefined, progress);
    model.model = '/models/updated.glb';
    const updated = await internals(manager).getOrCreateModelSource(model, {}, undefined, progress);

    expect(first.src).toBe('/models/main.glb');
    expect(first.isGltf).toBe(true);
    expect(cached).toBe(first);
    expect(progress).toHaveBeenCalledWith(50, 'cached-model');
    expect(updated.src).toBe('/models/updated.glb');
    expect(fetchModelData).toHaveBeenCalledTimes(2);
  });

  it('does not add a model to the scene when it was removed while still loading', async () => {
    // The failure this pins: showModelById clears the scene, awaits the loader, and only then adds the result. A
    // file removed during that await used to reappear on screen.
    const scene = new THREE.Scene();
    const manager = new ModelManager(scene);
    await manager.loadModel('/models/femur.obj', 'model-1', true, null);

    let finishLoading: () => void = () => undefined;
    vi.spyOn(internals(manager), 'getOrCreateModelSource').mockResolvedValue(source('/models/femur.obj'));
    vi.spyOn(internals(manager), 'loadObjModel').mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finishLoading = resolve;
      });
      return new THREE.Object3D();
    });

    const displaying = manager.showModelById('model-1', () => undefined, {});
    await vi.waitFor(() => expect(internals(manager).loadObjModel).toHaveBeenCalled());
    await manager.removeModel('model-1', () => undefined);
    finishLoading();
    await displaying;

    expect(scene.children).toHaveLength(0);
  });

  it('does not add a stale model when another one is asked for mid-load', async () => {
    const scene = new THREE.Scene();
    const manager = new ModelManager(scene);
    await manager.loadModel('/models/first.obj', 'model-1', true, null);
    await manager.loadModel('/models/second.obj', 'model-2', false, null);

    const first = manager.findModel('model-1')!;
    const firstLoader = new THREE.Object3D();
    const secondLoader = new THREE.Object3D();

    let finishFirst: () => void = () => undefined;
    vi.spyOn(internals(manager), 'getOrCreateModelSource').mockResolvedValue(source('/models/x.obj'));
    vi.spyOn(internals(manager), 'loadObjModel').mockImplementation(async (target: Model) => {
      if (target === first) {
        await new Promise<void>((resolve) => {
          finishFirst = resolve;
        });
        return firstLoader;
      }
      return secondLoader;
    });

    const slow = manager.showModelById('model-1', () => undefined, {});
    await vi.waitFor(() => expect(internals(manager).loadObjModel).toHaveBeenCalledTimes(1));
    await manager.showModelById('model-2', () => undefined, {});
    finishFirst();
    await slow;

    expect(scene.children).toEqual([secondLoader]);
  });
  it('#77: a stale load of the same model finishing late does not replace the object in the scene', async () => {
    // New. The old manager assigned modelLoader inside the loader callback, before its stale check: a load of the
    // same model that was overtaken (remove → show again) still overwrote modelLoader, so the scene held the new
    // object while the model pointed at the old one — "sceneContainsCurrentModelLoader" false, and the next
    // removal removed the wrong object.
    const scene = new THREE.Scene();
    const manager = new ModelManager(scene);
    await manager.loadModel('/models/femur.obj', 'model-1', true, null);
    const model = manager.findModel('model-1')!;
    const stale = new THREE.Object3D();
    const fresh = new THREE.Object3D();

    let finishStale: () => void = () => undefined;
    vi.spyOn(internals(manager), 'getOrCreateModelSource').mockResolvedValue(source('/models/femur.obj'));
    vi.spyOn(internals(manager), 'loadObjModel')
      .mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => (finishStale = resolve));
        return stale;
      })
      .mockResolvedValueOnce(fresh);

    const first = manager.showModelById('model-1', () => undefined, {});
    await vi.waitFor(() => expect(internals(manager).loadObjModel).toHaveBeenCalledTimes(1));
    await manager.removeModel('model-1', () => undefined);
    await manager.showModelById('model-1', () => undefined, {});
    finishStale();
    await first;

    expect(scene.children).toEqual([fresh]);
    expect(model.modelLoader).toBe(fresh);
    expect(manager.getCurrentModel()).toBe(model);
  });
});

describe('ModelManager: cancelled while the OBJ reader downloads (#808)', () => {
  it('ends at once, and says nothing', async () => {
    vi.resetModules();
    vi.doMock('../../src/onDemand', () => new Promise(() => undefined));
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const manager = new ModelManager(null);
    const model = new Model('model-1', '/models/model.obj');
    internals(manager).models.push(model);
    internals(manager).modelSourceCache.set('model-1', source('/models/model.obj'));
    const stop = new AbortController();
    const progress = vi.fn();
    const shown = manager.showModelById(
      'model-1',
      () => undefined,
      {},
      {
        onProgress: progress,
        signal: stop.signal,
      },
    );
    await vi.waitFor(() => expect(progress).toHaveBeenCalledWith(50, 'parsing-model'));

    stop.abort();

    await expect(shown).rejects.toMatchObject({ name: 'AbortError' });
    expect(error).not.toHaveBeenCalled();
    vi.doUnmock('../../src/onDemand');
  });
});
