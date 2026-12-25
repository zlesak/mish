import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Model } from '../../src/scene/Model';
import { ViewerController, type ViewerModel } from '../../src/scene/ViewerController';

// Regression tests from the DEVCR-V3 review of W9 (probes P1, P2, P3, P7 by the reviewer, kept as written where
// possible). F1: cancel / remove-while-loading abort only their own operations; F3: GPU resources of a replaced
// object are freed; F2: no background is loaded through <img> (no Authorization header possible).

vi.mock('../../src/scene/SceneSetup', async (importOriginal) => {
  const { SceneSetup } = await importOriginal<typeof import('../../src/scene/SceneSetup')>();
  return {
    SceneSetup: {
      ...SceneSetup,
      createRenderer: (canvas: HTMLCanvasElement) => ({
        domElement: canvas,
        render: vi.fn(),
        setSize: vi.fn(),
        setPixelRatio: vi.fn(),
        setAnimationLoop: vi.fn(),
        getSize: vi.fn(),
        dispose: vi.fn(),
        forceContextLoss: vi.fn(),
      }),
    },
  };
});

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
type FetchCall = { url: string; init: RequestInit };

function fakeFetch(holdIf: (url: string) => boolean = () => false) {
  const calls: FetchCall[] = [];
  const held: Array<() => void> = [];
  const fetchMock = vi.fn((url: string, init: RequestInit) => {
    calls.push({ url, init });
    const respond = () => new Response(OBJ, { status: 200 });
    if (holdIf(url)) {
      return new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        held.push(() => resolve(respond()));
      });
    }
    return Promise.resolve(respond());
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, release: () => held.splice(0).forEach((r) => r()) };
}

function fakeImages() {
  const originalCreateElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const element = originalCreateElement(tag);
    if (tag === 'img') {
      Object.defineProperty(element, 'src', { set: () => (element as HTMLImageElement).onload?.(new Event('load')) });
    }
    return element;
  }) as typeof document.createElement);
}

async function viewer() {
  const onError = vi.fn();
  const controller = new ViewerController({ getToken: () => 'token-123', onError });
  const canvas = document.createElement('canvas');
  const parent = document.createElement('div');
  parent.append(canvas);
  document.body.append(parent);
  await controller.init(canvas);
  return { controller, onError };
}

type Internals = {
  scene: {
    modelManager: { findModel(id: string): { loadedMainTexture: unknown; modelLoader: THREE.Object3D | null } | null };
    scene: THREE.Scene;
  };
};
const sceneOf = (c: ViewerController) => (c as unknown as Internals).scene;

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
});

describe('F1: cancel scope (models with textures)', () => {
  it('P1 removing model A while an unrelated model B texture downloads must not abort B texture', async () => {
    fakeImages();
    const net = fakeFetch((url) => url.endsWith('/b/texture'));
    const { controller } = await viewer();
    const a: ViewerModel = { id: 'a', url: '/a.obj' };
    const b: ViewerModel = { id: 'b', url: '/b.obj', mainTextureUrl: '/b/texture' };

    controller.sync([a, b], { activeModelId: 'b' });
    await vi.waitFor(() => expect(net.calls.some((c) => c.url === '/b/texture')).toBe(true));
    // The user deletes A while B's texture is downloading.
    controller.sync([b], { activeModelId: 'b' });
    net.release();
    await controller.idle();

    const textureCall = net.calls.find((c) => c.url === '/b/texture')!;
    expect(textureCall.init.signal!.aborted).toBe(false);
    expect(sceneOf(controller).modelManager.findModel('b')?.loadedMainTexture).toBeTruthy();
  });

  it('P2 cancel while the main texture downloads also keeps the model from being drawn', async () => {
    fakeImages();
    const net = fakeFetch((url) => url.endsWith('/texture'));
    const { controller } = await viewer();
    controller.sync([{ id: 'm', url: '/m.obj', mainTextureUrl: '/m/texture' }], { activeModelId: 'm' });
    await vi.waitFor(() => expect(net.calls.some((c) => c.url === '/m/texture')).toBe(true));

    controller.cancelLoading(); // the "Zrušit načítání" button
    await controller.idle();

    // Expected after cancel: nothing more is downloaded, and the file that came beside the texture is not drawn.
    expect(net.calls.map((c) => c.url)).toEqual(['/m/texture', '/m.obj']);
    expect(controller.getDebugState().currentModelId).toBeNull();
  });
});

describe('F3: GPU resources on A -> B -> A', () => {
  it('P3 the first object of A is disposed when A is parsed again', async () => {
    fakeFetch();
    const { controller } = await viewer();
    const models: ViewerModel[] = [
      { id: 'a', url: '/a.obj' },
      { id: 'b', url: '/b.obj' },
      { id: 'c', url: '/c.obj' },
      { id: 'd', url: '/d.obj' },
    ];
    controller.sync(models, { activeModelId: 'a' });
    await controller.idle();
    const firstA = sceneOf(controller).modelManager.findModel('a')!.modelLoader!;
    const disposed = vi.fn();
    firstA.traverse((o) => (o as THREE.Mesh).geometry?.addEventListener('dispose', disposed));

    // Two that were left are kept (ViewerController.hidden.test.ts): the third pushes `a` out.
    for (const id of ['b', 'c', 'd']) {
      controller.sync(models, { activeModelId: id });
      await controller.idle();
    }
    controller.sync(models, { activeModelId: 'a' });
    await controller.idle();

    const secondA = sceneOf(controller).modelManager.findModel('a')!.modelLoader!;
    expect(secondA).not.toBe(firstA); // re-parsed
    expect(sceneOf(controller).scene.children.includes(firstA)).toBe(false);
    expect(disposed).toHaveBeenCalled(); // otherwise its GPU buffers stay allocated
  });
});

describe('F1: what a cancel leaves behind', () => {
  it('a cancelled model stays unloaded until it is asked for again, then loads completely', async () => {
    fakeImages();
    let hold = true;
    const net = fakeFetch((url) => hold && url.endsWith('/texture'));
    const { controller, onError } = await viewer();
    const m: ViewerModel = { id: 'm', url: '/m.obj', mainTextureUrl: '/m/texture' };
    controller.sync([m], { activeModelId: 'm' });
    await vi.waitFor(() => expect(net.calls).toHaveLength(2));

    controller.cancelLoading();
    await controller.idle();
    hold = false;
    controller.sync([{ ...m }], { activeModelId: 'm' });
    await controller.idle();
    expect(net.calls).toHaveLength(2);
    controller.sync([m], { activeModelId: null });
    controller.sync([m], { activeModelId: 'm' });
    await controller.idle();

    const model = sceneOf(controller).modelManager.findModel('m');
    expect(model?.loadedMainTexture).toBeTruthy();
    expect(controller.getDebugState()).toMatchObject({ currentModelId: 'm', sceneContainsCurrentModelLoader: true });
    expect(onError).not.toHaveBeenCalled();
  });

  it('removing a model being loaded aborts its own download only, the other model still shows', async () => {
    fakeImages();
    const net = fakeFetch((url) => url === '/a.obj');
    const { controller } = await viewer();
    const a: ViewerModel = { id: 'a', url: '/a.obj' };
    const b: ViewerModel = { id: 'b', url: '/b.obj', mainTextureUrl: '/b/texture' };
    controller.sync([a, b], { activeModelId: 'a' });
    await vi.waitFor(() => expect(net.calls.some((c) => c.url === '/a.obj')).toBe(true));

    controller.sync([b], { activeModelId: 'b' });
    await controller.idle();

    expect(net.calls.find((c) => c.url === '/a.obj')!.init.signal!.aborted).toBe(true);
    expect(net.calls.filter((c) => c.url !== '/a.obj').every((c) => !c.init.signal!.aborted)).toBe(true);
    expect(controller.getDebugState()).toMatchObject({ currentModelId: 'b', sceneContainsCurrentModelLoader: true });
    expect(sceneOf(controller).modelManager.findModel('b')?.loadedMainTexture).toBeTruthy();
  });
});

describe('F3: resource count over A -> B -> A -> B -> A', () => {
  it('only the objects of the current models hold geometries, materials and file textures', async () => {
    fakeImages();
    fakeFetch();
    const { controller } = await viewer();
    const models: ViewerModel[] = [
      { id: 'a', url: '/a.obj' },
      { id: 'b', url: '/b.obj', mainTextureUrl: '/b/texture' },
    ];
    type Disposable = { addEventListener(type: 'dispose', fn: () => void): void };
    const created = new Set<Disposable>();
    const disposed = new Set<Disposable>();
    const track = (obj: THREE.Object3D) =>
      obj.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.Material[];
        const textures = materials.flatMap((m) => Object.values(m).filter((v): v is THREE.Texture => v?.isTexture));
        for (const r of [mesh.geometry, ...materials, ...textures] as Disposable[]) {
          if (created.has(r)) continue;
          created.add(r);
          r.addEventListener('dispose', () => disposed.add(r));
        }
      });

    for (const active of ['a', 'b', 'a', 'b', 'a']) {
      controller.sync(models, { activeModelId: active });
      await controller.idle();
      for (const id of ['a', 'b']) {
        const loader = sceneOf(controller).modelManager.findModel(id)?.modelLoader;
        if (loader) track(loader);
      }
    }

    const live = new Set<Disposable>();
    for (const id of ['a', 'b']) {
      const loader = sceneOf(controller).modelManager.findModel(id)?.modelLoader;
      if (!loader) continue;
      const before = created.size;
      track(loader);
      expect(created.size).toBe(before);
      loader.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        live.add(mesh.geometry as unknown as Disposable);
        for (const m of (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.Material[]) {
          live.add(m as unknown as Disposable);
          for (const v of Object.values(m)) if (v?.isTexture) live.add(v as Disposable);
        }
      });
    }
    const leaked = [...created].filter((r) => !disposed.has(r) && !live.has(r));
    expect(leaked).toEqual([]);
    // The model's own main texture survives: the current object of B still shows it.
    const b = sceneOf(controller).modelManager.findModel('b') as unknown as { loadedMainTexture: THREE.Texture };
    expect(disposed.has(b.loadedMainTexture as unknown as Disposable)).toBe(false);
  });
});

describe('F2: no background through <img>', () => {
  it('P7 a cube-map background is not offered any more: nothing loads, the spec is rejected', async () => {
    const net = fakeFetch();
    const imageLoads: string[] = [];
    vi.spyOn(THREE.ImageLoader.prototype, 'load').mockImplementation(function (this: THREE.ImageLoader, url: string) {
      imageLoads.push((this.path ?? '') + url);
      return document.createElement('img');
    } as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { controller } = await viewer();

    await controller.setBackground({
      type: 'cube',
      value: { path: '/api/skybox/', files: ['px', 'nx', 'py', 'ny', 'pz', 'nz'] },
    } as never);

    expect(imageLoads).toHaveLength(0);
    expect(net.calls).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith('Invalid background spec', expect.objectContaining({ type: 'cube' }));
  });
});

describe('Re-review round 2: H1 base materials after A -> B -> A', () => {
  it('H1 after A -> B -> A (re-parse), removing the main texture restores the file materials', async () => {
    fakeImages();
    fakeFetch();
    const { controller } = await viewer();
    const a: ViewerModel = { id: 'a', url: '/a.obj', mainTextureUrl: '/a/texture' };
    const b: ViewerModel = { id: 'b', url: '/b.obj' };
    controller.sync([a, b], { activeModelId: 'a' });
    await controller.idle();
    controller.sync([a, b], { activeModelId: 'b' });
    await controller.idle();
    controller.sync([a, b], { activeModelId: 'a' });
    await controller.idle();
    const model = sceneOf(controller).modelManager.findModel('a')!;
    const main = model.loadedMainTexture;
    expect(main).toBeTruthy();
    // host drops the main texture
    controller.sync([{ ...a, mainTextureUrl: null }, b], { activeModelId: 'a' });
    await controller.idle();
    const maps: unknown[] = [];
    model.modelLoader!.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if ((o as THREE.Mesh).isMesh) maps.push(m?.map ?? null);
    });
    expect(maps.length).toBeGreaterThan(0);
    expect(maps.every((m) => m !== main)).toBe(true);
  });

  it('H1-control: same without A -> B -> A restores the file materials', async () => {
    fakeImages();
    fakeFetch();
    const { controller } = await viewer();
    const a: ViewerModel = { id: 'a', url: '/a.obj', mainTextureUrl: '/a/texture' };
    controller.sync([a], { activeModelId: 'a' });
    await controller.idle();
    const model = sceneOf(controller).modelManager.findModel('a')!;
    const main = model.loadedMainTexture;
    controller.sync([{ ...a, mainTextureUrl: null }], { activeModelId: 'a' });
    await controller.idle();
    const maps: unknown[] = [];
    model.modelLoader!.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if ((o as THREE.Mesh).isMesh) maps.push(m?.map ?? null);
    });
    expect(maps.every((m) => m !== main)).toBe(true);
  });
});

describe('Re-review round 2: H1 remembered file materials stay bounded', () => {
  it('after A -> B -> A -> B -> A, A remembers file materials only for the meshes it has now', async () => {
    fakeImages();
    fakeFetch();
    const { controller } = await viewer();
    const a: ViewerModel = { id: 'a', url: '/a.obj', mainTextureUrl: '/a/texture' };
    const b: ViewerModel = { id: 'b', url: '/b.obj' };
    for (const active of ['a', 'b', 'a', 'b', 'a']) {
      controller.sync([a, b], { activeModelId: active });
      await controller.idle();
    }
    const model = sceneOf(controller).modelManager.findModel('a') as unknown as {
      modelLoader: THREE.Object3D;
      baseMaterialsByMeshId: Map<string, unknown>;
    };
    const meshIds: string[] = [];
    model.modelLoader.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) meshIds.push(o.uuid);
    });
    expect([...model.baseMaterialsByMeshId.keys()].sort()).toEqual(meshIds.sort());
  });
});

describe('Re-review round 2: H3 highlight textures', () => {
  it('H3 a highlight result replaced by the next highlight is disposed', async () => {
    const model = new Model('m', '/m.obj');
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());
    const group = new THREE.Group();
    group.add(mesh);
    model.modelLoader = group;
    const first = new THREE.CanvasTexture(document.createElement('canvas'));
    const second = new THREE.CanvasTexture(document.createElement('canvas'));
    const disposed = vi.fn();
    first.addEventListener('dispose', disposed);
    model.applyTexture(first); // area 1 highlighted (TextureManager.applyMaskToMainTexture → model.applyTexture)
    model.applyTexture(second); // area 2 highlighted
    expect((mesh.material as THREE.MeshStandardMaterial).map).toBe(second);
    expect(disposed).toHaveBeenCalled(); // otherwise every highlight keeps a full-size texture on the GPU
  });
});

describe('Re-review round 2: H3 keeps what is still needed', () => {
  it('textures the model owns and the file texture kept for restoring are not disposed by a highlight', () => {
    const model = new Model('m', '/m.obj');
    const fileMap = new THREE.Texture();
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map: fileMap }));
    const group = new THREE.Group();
    group.add(mesh);
    model.modelLoader = group;
    const main = new THREE.Texture();
    model.setMainTexture('/main.png', main);
    const disposed = vi.fn();
    fileMap.addEventListener('dispose', disposed);
    main.addEventListener('dispose', disposed);

    model.applyTexture(main); // replaces the file's map (kept in the base materials for restoring)
    model.applyTexture(new THREE.CanvasTexture(document.createElement('canvas'))); // replaces the owned main texture
    model.restoreBaseMaterials();

    expect(disposed).not.toHaveBeenCalled();
    expect((mesh.material as THREE.MeshStandardMaterial).map).toBe(fileMap);
  });
});

describe('Re-review round 2: H4 abort listeners', () => {
  it('H4 completed loads do not leave abort listeners on long-lived signals', async () => {
    fakeFetch();
    const { controller } = await viewer();
    const models: ViewerModel[] = [
      { id: 'a', url: '/a.obj' },
      { id: 'b', url: '/b.obj' },
    ];
    controller.sync(models, { activeModelId: 'a' });
    await controller.idle();
    let live = 0;
    const add = AbortSignal.prototype.addEventListener;
    const remove = AbortSignal.prototype.removeEventListener;
    vi.spyOn(AbortSignal.prototype, 'addEventListener').mockImplementation(function (
      this: AbortSignal,
      ...args: Parameters<typeof add>
    ) {
      if (args[0] === 'abort') live++;
      return add.apply(this, args);
    });
    vi.spyOn(AbortSignal.prototype, 'removeEventListener').mockImplementation(function (
      this: AbortSignal,
      ...args: Parameters<typeof remove>
    ) {
      if (args[0] === 'abort') live--;
      return remove.apply(this, args);
    });
    for (let i = 0; i < 50; i++) {
      controller.sync(models, { activeModelId: i % 2 ? 'a' : 'b' });
      await controller.idle();
    }
    expect(live).toBeLessThan(10);
  });
});
