import * as THREE from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Model } from '../../src/scene/Model';
import { ViewerController, type ViewerModel } from '../../src/scene/ViewerController';

// A model that is left stays ready for its return: not parsed again and its textures not uploaded again. Only the last
// two left are kept so; an older one gives its memory back and is read again when it is opened.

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
        dispose: vi.fn(),
        forceContextLoss: vi.fn(),
      }),
    },
  };
});

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nf 1/1 2/2 3/3\n';
const fetched: string[] = [];
let parse: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetched.length = 0;
  parse = vi.spyOn(OBJLoader.prototype, 'parse');
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      fetched.push(url);
      return new Response(OBJ);
    }),
  );
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const element = createElement(tag);
    if (tag === 'img')
      Object.defineProperty(element, 'src', { set: () => (element as HTMLImageElement).onload?.(new Event('load')) });
    return element;
  }) as typeof document.createElement);
});

const model = (id: string): ViewerModel => ({
  id,
  url: `/${id}.obj`,
  mainTextureUrl: `/${id}/main`,
  textures: [{ id: `${id}-parts`, url: `/${id}/parts` }],
});
const MODELS = ['a', 'b', 'c', 'd'].map(model);

async function viewer() {
  const controller = new ViewerController();
  const canvas = document.createElement('canvas');
  const parent = document.createElement('div');
  parent.append(canvas);
  document.body.append(parent);
  await controller.init(canvas);
  const show = async (id: string, models = MODELS, textureId: string | null = null) => {
    controller.sync(models, { activeModelId: id, textureId });
    await controller.idle();
  };
  const of = (id: string) =>
    (
      controller as unknown as { scene: { modelManager: { findModel(id: string): Model | null } } }
    ).scene.modelManager.findModel(id)!;
  return { controller, show, of };
}

const mesh = (m: Model) => m.modelLoader!.getObjectByProperty('isMesh', true) as THREE.Mesh;
const map = (m: Model) => (mesh(m).material as THREE.MeshStandardMaterial).map;

/** What was disposed of the model's object and textures since the call. */
function disposals(m: Model) {
  const freed: string[] = [];
  mesh(m).geometry.addEventListener('dispose', () => freed.push('geometry'));
  m.loadedMainTexture!.addEventListener('dispose', () => freed.push('main'));
  m.otherTextures[0]!.texture.addEventListener('dispose', () => freed.push('parts'));
  return freed;
}

describe('a model that was left', () => {
  it('comes back without its file read again and with no texture uploaded again', async () => {
    const { show, of } = await viewer();
    await show('a');
    const object = of('a').modelLoader;
    const uploaded = of('a').loadedMainTexture!.version;
    await show('b');
    parse.mockClear();

    await show('a');

    expect(parse).not.toHaveBeenCalled();
    expect(of('a').modelLoader).toBe(object);
    expect(object!.parent).not.toBeNull();
    expect(map(of('a'))).toBe(of('a').loadedMainTexture);
    expect(of('a').loadedMainTexture!.version).toBe(uploaded);
  });

  it('comes back with its main texture, whatever was shown when it was left', async () => {
    const { show, of } = await viewer();
    await show('a');
    await show('a', MODELS, 'a-parts');
    expect(map(of('a'))).toBe(of('a').otherTextures[0]!.texture);
    await show('b');

    await show('a');

    expect(map(of('a'))).toBe(of('a').loadedMainTexture);
  });

  it('comes back with the look of its file when the main texture is gone meanwhile', async () => {
    const { show, of } = await viewer();
    const without = MODELS.map((m) => (m.id === 'a' ? { ...m, mainTextureUrl: null } : m));
    await show('a');
    await show('b');

    await show('a', without);

    expect(map(of('a'))).toBeNull();
  });

  it('without a main texture comes back with the look of its file, not the texture it was left with', async () => {
    const { show, of } = await viewer();
    const models = MODELS.map((m) => (m.id === 'a' ? { ...m, mainTextureUrl: null } : m));
    await show('a', models);
    await show('a', models, 'a-parts');
    expect(map(of('a'))).toBe(of('a').otherTextures[0]!.texture);
    await show('b', models);

    await show('a', models);

    expect(map(of('a'))).toBeNull();
  });

  it('is read again when its file was replaced', async () => {
    const { controller, show, of } = await viewer();
    await show('a');
    const object = of('a').modelLoader;
    await show('b');
    parse.mockClear();
    await controller.loadModel('/a2.obj', 'a', false, null);

    await show('a');

    expect(parse).toHaveBeenCalledTimes(1);
    expect(fetched).toContain('/a2.obj');
    expect(of('a').modelLoader).not.toBe(object);
  });

  it('is read again when its file is registered again under the same address', async () => {
    const { controller, show, of } = await viewer();
    await show('a');
    await show('b');
    parse.mockClear();
    await controller.loadModel('/a.obj', 'a', false, null);

    await show('a');

    expect(parse).toHaveBeenCalledTimes(1);
    expect(of('a').modelLoader).not.toBeNull();
  });

  it('keeps the two left last; an older one gives its memory back and is read again, its files not fetched', async () => {
    const { show, of } = await viewer();
    await show('a');
    await show('b');
    await show('c');
    const freedA = disposals(of('a'));
    const freedB = disposals(of('b'));
    expect(of('a').modelLoader).not.toBeNull();

    await show('d');

    expect(of('a').modelLoader).toBeNull();
    // Nothing of the released object's file materials stays.
    expect((of('a') as unknown as { baseMaterialsByMeshId: Map<string, unknown> }).baseMaterialsByMeshId.size).toBe(0);
    expect(new Set(freedA)).toEqual(new Set(['geometry', 'main', 'parts']));
    expect(freedB).toEqual([]);
    expect(['b', 'c', 'd'].every((id) => of(id).modelLoader)).toBe(true);

    parse.mockClear();
    fetched.length = 0;
    await show('a');

    expect(parse).toHaveBeenCalledTimes(1);
    expect(fetched).toEqual([]);
    expect(map(of('a'))).toBe(of('a').loadedMainTexture);
    // Now `b` is the oldest.
    expect(of('b').modelLoader).toBeNull();
  });

  it('counts from when it was left, not from when it was first shown', async () => {
    const { show, of } = await viewer();
    for (const id of ['a', 'b', 'c', 'a', 'd']) await show(id);

    expect(of('b').modelLoader).toBeNull();
    expect(of('a').modelLoader).not.toBeNull();
    expect(of('c').modelLoader).not.toBeNull();
  });
});
