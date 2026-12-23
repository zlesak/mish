import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewerController, type ViewerModel } from '../../src/scene/ViewerController';

// Regression tests from the DEVCR review of M2-6. F2: a new version under the same id (A → A′ → A″) frees every
// texture of the replaced version – main and other textures (area masks) – not only the one on the material. The real
// scene, model manager and texture manager; only the WebGL renderer, fetch and image decoding are replaced.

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

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nf 1/1 2/2 3/3\n';

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(OBJ, { status: 200 })),
  );
  // jsdom decodes no images: an <img> "loads" as soon as it gets a src.
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const element = createElement(tag);
    if (tag === 'img') {
      Object.defineProperty(element, 'src', { set: () => (element as HTMLImageElement).onload?.(new Event('load')) });
    }
    return element;
  }) as typeof document.createElement);
});

/** Every texture created while the test runs, and which of them were disposed. */
function trackTextures() {
  const created = new Set<THREE.Texture>();
  const disposed = new Set<THREE.Texture>();
  const original = THREE.Texture.prototype.dispose;
  vi.spyOn(THREE.Texture.prototype, 'dispose').mockImplementation(function (this: THREE.Texture) {
    disposed.add(this);
    original.call(this);
  });
  return { created, disposed };
}

type Internals = {
  scene: {
    modelManager: {
      findModel(
        id: string,
      ): { loadedMainTexture: THREE.Texture | null; otherTextures: Array<{ texture: THREE.Texture }> } | null;
    };
  };
};

describe('DEVCR-M2-6 F2: versions A → A′ → A″ free the textures of the replaced versions', () => {
  it('main and other textures (masks) of every replaced version are disposed; the current ones are not', async () => {
    const { disposed } = trackTextures();
    const onError = vi.fn();
    const controller = new ViewerController({ onError });
    await controller.init(document.createElement('canvas'));
    const owned = (id = 'a') => {
      const model = (controller as unknown as Internals).scene.modelManager.findModel(id)!;
      return [model.loadedMainTexture!, ...model.otherTextures.map((t) => t.texture)];
    };
    const version = (v: number): ViewerModel => ({
      id: 'a',
      url: '/a.obj',
      version: v,
      mainTextureUrl: `/a/main-${v}`,
      textures: [
        { id: 't1', url: `/a/t1-${v}` },
        { id: 't2', url: `/a/t2-${v}` },
      ],
    });

    // Another model of the page stays untouched by the versions of `a`.
    const other: ViewerModel = {
      id: 'b',
      url: '/b.obj',
      mainTextureUrl: '/b/main',
      textures: [{ id: 'tb', url: '/b/tb' }],
    };
    const replaced: THREE.Texture[] = [];
    let otherModel: THREE.Texture[] = [];
    // Its textures are loaded once it has been on screen.
    controller.sync([version(1), other], { activeModelId: 'b' });
    await controller.idle();
    for (const v of [1, 2, 3]) {
      if (v > 1) replaced.push(...owned());
      if (v === 2) otherModel = owned('b');
      // The mask t1 was on screen (uploaded to the GPU), then back to the main texture.
      controller.sync([version(v), other], { activeModelId: 'a', textureId: 't1' });
      await controller.idle();
      controller.sync([version(v), other], { activeModelId: 'a', textureId: null });
      await controller.idle();
    }

    expect(onError).not.toHaveBeenCalled();
    expect(replaced).toHaveLength(6); // 2 versions × (main + 2 masks)
    expect(replaced.filter((t) => !disposed.has(t))).toEqual([]);
    const current = owned();
    expect(current).toHaveLength(3);
    expect(current.filter((t) => disposed.has(t))).toEqual([]);
    expect(otherModel).toHaveLength(2);
    expect(owned('b')).toEqual(otherModel);
    expect(otherModel.filter((t) => disposed.has(t))).toEqual([]);
  });
});
