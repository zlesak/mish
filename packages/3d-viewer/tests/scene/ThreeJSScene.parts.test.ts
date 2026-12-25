import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { CameraRig } from '../../src/scene/CameraRig';
import { Model } from '../../src/scene/Model';
import { partsBlendState } from '../../src/scene/partsBlend';
import { ThreeJSScene } from '../../src/scene/ThreeJSScene';
import { TextureManager } from '../../src/scene/TextureManager';
import { ViewerController, type ViewerModel } from '../../src/scene/ViewerController';
import { fakePartsWorker, partsTexture, settle as answered } from '../partsWorker';

// The mask worker that keys an areas texture: the real handler without a worker.
const workers = vi.hoisted(() => ({ start: null as null | (() => Worker) }));
vi.mock('../../src/scene/TextureManager', async (original) => ({
  ...(await original<typeof import('../../src/scene/TextureManager')>()),
  createMaskWorker: () => workers.start!(),
}));

// #455: the scene keeps the materials of the model on screen in the mode the user chose – after a texture switch, a
// highlight (and its removal), a thumbnail, the same model shown again – and loads the blend's code lazily, once. No
// WebGL here: rendering is a stand-in, the model and its textures are real objects, the worker the real handler.

type Bag = Record<string, unknown>;

/** The last load of the blend's code a scene asked for: a loaded machine takes its time over it. */
let loading: Promise<unknown> = Promise.resolve();
/** The code is there, and the worker has answered. */
const settle = async () => {
  await loading.catch(() => {});
  await answered();
};

function setup(csv: Record<string, string[]> = { parts: ['#d22d40'], 'parts-2': ['#2d6fd2'] }) {
  const onPartsAsIs = vi.fn();
  const onPartsUnavailable = vi.fn();
  // The CSVs: a red area on white, a blue area on white.
  const areas = Object.entries(csv).flatMap(([textureId, colors]) => colors.map((color) => ({ textureId, color })));
  const subject = new ThreeJSScene({ onPartsAsIs, onPartsUnavailable, getAreas: () => areas });
  const model = new Model('m1', '/m1.glb');
  const materials = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()];
  const root = new THREE.Group();
  for (const material of materials) root.add(new THREE.Mesh(new THREE.BufferGeometry(), material));
  model.modelLoader = root;
  const main = new THREE.Texture();
  model.setMainTexture('/main.png', main);
  model.addOtherTexture(
    'parts',
    partsTexture([
      [210, 45, 64],
      [255, 255, 255],
    ]),
  );
  model.addOtherTexture(
    'parts-2',
    partsTexture([
      [45, 111, 210],
      [255, 255, 255],
    ]),
  );
  const parts = model.getOtherTexture('parts')!.texture;
  const internals = subject as unknown as Bag;
  const scene = new THREE.Scene();
  scene.add(root);
  internals['scene'] = scene;
  internals['modelManager'] = {
    getCurrentModel: () => model,
    findModel: (id: string) => (id === 'm1' ? model : null),
    clear: vi.fn(),
  };
  const textureManager = new TextureManager(() => {
    throw new Error('no mask worker in this test');
  });
  internals['textureManager'] = textureManager;
  const worker = fakePartsWorker();
  workers.start = worker.start;
  const importPartsBlend = vi.fn(() => import('../../src/scene/partsBlend'));
  internals['importPartsBlend'] = () => (loading = importPartsBlend());
  /** A highlight as the worker would draw it: a canvas texture of the main one with the area in. */
  const highlight = vi.spyOn(textureManager, 'applyMaskToMainTexture').mockImplementation(async (m, ...args) => {
    // Nothing to draw over.
    if (args[5] === 'main' && !m.loadedMainTexture) return null;
    m.applyTexture(new THREE.CanvasTexture(document.createElement('canvas')));
    return { model: m, lastSelectedTextureId: 'parts', focus: null };
  });
  const meshMaterials = () => {
    const found: THREE.MeshStandardMaterial[] = [];
    root.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) found.push((child as THREE.Mesh).material as THREE.MeshStandardMaterial);
    });
    return found;
  };
  const states = () => meshMaterials().map((m) => partsBlendState(m));
  const blending = () => states().every((s) => s?.blend === true && s.main === main);
  const plain = () => states().every((s) => s === null || (!s.blend && s.main === null));
  const usesMain = () => meshMaterials().some((m) => m.map === main || partsBlendState(m)?.main === main);
  const over = async () => {
    await subject.setPartsTextureMode('over-main');
    await settle();
  };
  return {
    subject,
    internals,
    model,
    main,
    parts,
    worker,
    importPartsBlend,
    highlight,
    meshMaterials,
    states,
    blending,
    plain,
    usesMain,
    over,
    onPartsAsIs,
    onPartsUnavailable,
  };
}

describe('#455 the scene in each mode', () => {
  it('"as-is" (default): an areas texture is the plain map, the blend code is never loaded, the main texture never bound', async () => {
    const t = setup();
    await t.subject.switchOtherTexture('m1', 'parts');
    expect(t.meshMaterials().every((m) => m.map === t.parts)).toBe(true);
    expect(t.states()).toEqual([null, null]);
    expect(t.importPartsBlend).not.toHaveBeenCalled();
    expect(t.usesMain()).toBe(false);
  });

  it('"over-main": the areas texture blends over the main one; the main texture shown or back to "as-is" restores the plain map', async () => {
    const t = setup();
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    expect(t.blending()).toBe(true);
    expect(t.meshMaterials().every((m) => m.map instanceof THREE.DataTexture)).toBe(true);

    await t.subject.switchToMainTexture('m1');
    expect(t.meshMaterials().every((m) => m.map === t.main)).toBe(true);
    expect(t.plain()).toBe(true);

    await t.subject.switchOtherTexture('m1', 'parts-2');
    await settle();
    expect(t.blending()).toBe(true);

    await t.subject.setPartsTextureMode('as-is');
    expect(t.plain()).toBe(true);
    expect(t.meshMaterials().every((m) => m.map === t.model.getOtherTexture('parts-2')!.texture)).toBe(true);
  });

  it('lazily, once: nothing is loaded or bound before "over-main"; the code loads once however often the mode changes', async () => {
    const t = setup();
    await t.subject.switchOtherTexture('m1', 'parts');
    expect(t.usesMain()).toBe(false);
    await t.over();
    expect(t.usesMain()).toBe(true);
    for (let i = 0; i < 3; i++) {
      await t.subject.setPartsTextureMode('as-is');
      await t.over();
    }
    await t.subject.switchOtherTexture('m1', 'parts-2');
    expect(t.importPartsBlend).toHaveBeenCalledTimes(1);
  });

  it('back to "as-is" frees the GPU copy of the main texture only when nothing shows it', async () => {
    const t = setup();
    const dispose = vi.spyOn(t.main, 'dispose');
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    await t.subject.setPartsTextureMode('as-is');
    expect(dispose).toHaveBeenCalledTimes(1);

    await t.subject.switchToMainTexture('m1');
    await t.over();
    await t.subject.setPartsTextureMode('as-is');
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it.each(['as-is', 'over-main'] as const)(
    '%s: selecting an area draws the highlight (never blended); clearing it brings back the areas texture in the mode',
    async (mode) => {
      const t = setup();
      if (mode === 'over-main') await t.over();
      await t.subject.switchOtherTexture('m1', 'parts');
      await settle();
      await t.subject.applyMaskToMainTexture('m1', 'parts', '#ff0000', 0.4);
      expect(t.highlight).toHaveBeenCalledTimes(1);
      expect(t.highlight.mock.calls[0]!.slice(1, 3)).toEqual(['parts', '#ff0000']);
      expect(t.meshMaterials()[0]!.map).toBeInstanceOf(THREE.CanvasTexture);
      expect(t.plain()).toBe(true);

      await t.subject.applyMaskToMainTexture('m1', null, null);
      if (mode === 'over-main') {
        // The coverage Model freed for the highlight is drawn again from its bytes – the areas stay (review r2).
        expect(t.blending()).toBe(true);
        const cover = t.meshMaterials()[0]!.map as THREE.DataTexture;
        expect(cover).toBeInstanceOf(THREE.DataTexture);
        expect([...(cover.image.data as Uint8Array).slice(0, 4)]).toEqual([210, 45, 64, 255]);
        expect(t.worker.requests).toHaveLength(1);
      } else {
        expect(t.meshMaterials().every((m) => m.map === t.parts)).toBe(true);
        expect(t.states()).toEqual([null, null]);
      }
    },
  );

  it('a thumbnail is drawn with the plain main texture, and the areas texture comes back over the main one', async () => {
    const t = setup();
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    const during: boolean[] = [];
    const renderer = {
      debug: { onShaderError: null },
      getSize: (v: THREE.Vector2) => v.set(400, 300),
      setSize: vi.fn(),
      render: vi.fn(),
      // What the picture is taken of.
      domElement: {
        toDataURL: () => {
          during.push(t.plain() && t.meshMaterials().every((m) => m.map === t.main));
          return 'data:image/jpeg;base64,';
        },
      },
    };
    (t.internals['rig'] as CameraRig).attach(
      new THREE.PerspectiveCamera(),
      { target: new THREE.Vector3(), update: vi.fn() } as never,
      document.createElement('canvas'),
    );
    Object.assign(t.internals, {
      renderer,
    });
    vi.spyOn(t.subject, 'fitCameraToModel').mockResolvedValue(undefined);
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      setTimeout(() => cb(0));
      return 1;
    });
    await t.subject.getThumbnail('m1', 64, 64);
    expect(during).toEqual([true]);
    await settle();
    expect(t.blending()).toBe(true);
    expect(t.meshMaterials().every((m) => m.map instanceof THREE.DataTexture)).toBe(true);
  });

  it('the main texture and back to the areas texture: the same coverage again, keyed once', async () => {
    const t = setup();
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    const cover = t.meshMaterials()[0]!.map;
    await t.subject.switchToMainTexture('m1');
    await t.subject.switchOtherTexture('m1', 'parts');
    expect(t.meshMaterials().every((m) => m.map === cover)).toBe(true);
    expect(t.blending()).toBe(true);
    expect(t.worker.requests).toHaveLength(1);
  });

  it('a removed model: its coverage is freed with it', async () => {
    const t = setup();
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    const freed = vi.spyOn(t.meshMaterials()[0]!.map!, 'dispose');
    let current: Model | null = t.model;
    Object.assign(t.internals['modelManager'] as object, {
      getCurrentModel: () => current,
      removeModel: vi.fn(async () => {
        current = null;
      }),
      forgetModel: vi.fn(),
    });
    freed.mockClear();
    await t.subject.removeModel('m1');
    expect(freed).toHaveBeenCalled();
  });

  it('a removed model: its coverage is freed with it', async () => {
    const t = setup();
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    const freed = vi.spyOn(t.meshMaterials()[0]!.map!, 'dispose');
    let current: Model | null = t.model;
    Object.assign(t.internals['modelManager'] as object, {
      getCurrentModel: () => current,
      removeModel: vi.fn(async () => {
        current = null;
      }),
      forgetModel: vi.fn(),
    });
    freed.mockClear();
    await t.subject.removeModel('m1');
    expect(freed).toHaveBeenCalled();
  });

  it('another model shown: the old model’s coverage is freed at once, bytes too', async () => {
    const t = setup();
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    const cover = t.meshMaterials()[0]!.map as THREE.DataTexture;
    const other = new Model('m2', '/m2.glb');
    let current: Model = t.model;
    Object.assign(t.internals['modelManager'] as object, {
      getCurrentModel: () => current,
      showModelById: vi.fn(async () => {
        current = other;
        return { model: other, lastSelectedTextureId: null };
      }),
    });
    vi.spyOn(t.subject as unknown as { getAuthHeaders: () => Promise<unknown> }, 'getAuthHeaders').mockResolvedValue(
      {},
    );
    await t.subject.showModelById('m2');
    expect(cover.image.data).toBeNull();
  });

  it('the same model shown again (its main texture back) stops blending', async () => {
    const t = setup();
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    vi.spyOn(t.subject, 'fitCameraToModel').mockResolvedValue(undefined);
    await t.subject.showModelById('m1');
    expect(t.meshMaterials().every((m) => m.map === t.main)).toBe(true);
    expect(t.plain()).toBe(true);
  });

  it('a mode chosen before the model is there applies once its areas texture is shown', async () => {
    const t = setup();
    await t.over();
    expect(t.states()).toEqual([null, null]);
    await t.subject.switchOtherTexture('m1', 'parts');
    await settle();
    expect(t.blending()).toBe(true);
  });

  it('an areas texture without a CSV: it alone shows as it is (the scene says which), the next one is blended', async () => {
    const t = setup({ 'parts-2': ['#2d6fd2'] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    expect(t.plain()).toBe(true);
    expect(t.onPartsUnavailable).toHaveBeenCalledExactlyOnceWith('m1', 'parts', []);
    expect(t.onPartsAsIs).not.toHaveBeenCalled();
    await t.subject.switchOtherTexture('m1', 'parts-2');
    await settle();
    expect(t.blending()).toBe(true);
    warn.mockRestore();
  });

  it('a failed load of the code: the scene says it shows "as-is", and the next choice tries again', async () => {
    const t = setup();
    t.importPartsBlend.mockRejectedValueOnce(new Error('chunk gone'));
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    expect(t.states()).toEqual([null, null]);
    expect(t.onPartsAsIs).toHaveBeenCalledTimes(1);
    await t.over();
    expect(t.importPartsBlend).toHaveBeenCalledTimes(2);
    expect(t.blending()).toBe(true);
  });
});

describe('#787 a removed or replaced texture, over the main texture', () => {
  const red = () =>
    partsTexture([
      [210, 45, 64],
      [255, 255, 255],
    ]);
  const preview = (textures: Record<string, string>, main = '/main.png'): ViewerModel[] => [
    {
      id: 'm1',
      url: '/m1.glb',
      mainTextureUrl: main,
      textures: Object.entries(textures).map(([id, url]) => ({ id, url })),
    },
  ];
  const both = { parts: '/a.png', 'parts-2': '/b.png' };
  const selection = { activeModelId: 'm1', textureId: 'parts' };

  /** The files the scene downloads: each URL gets its own texture; `held` ones wait, `broken` ones fail. */
  function downloads(textureManager: TextureManager) {
    const loaded = new Map<string, THREE.Texture>();
    const disposed = new Set<THREE.Texture>();
    const held = new Map<string, () => void>();
    const hold = new Set<string>();
    const broken = new Set<string>();
    const load = vi.spyOn(textureManager, 'loadTextureWithAuth').mockImplementation(async (url) => {
      if (hold.has(url)) await new Promise<void>((resolve) => held.set(url, resolve));
      if (broken.has(url)) throw new Error(`broken ${url}`);
      const texture = red();
      texture.addEventListener('dispose', () => disposed.add(texture));
      loaded.set(url, texture);
      return texture;
    });
    return { load, loaded, disposed, held, hold, broken };
  }

  /** A controller over the scene of `setup`, showing areas texture `parts` of the preview over the main texture. */
  async function shownInPreview(highlight?: { textureId: string; color: string }) {
    const t = setup();
    Object.assign(t.internals['modelManager'] as object, {
      loadModel: vi.fn(),
      showModelById: vi.fn(async () => ({ model: t.model, lastSelectedTextureId: null })),
    });
    const textureManager = t.internals['textureManager'] as TextureManager;
    const files = downloads(textureManager);
    vi.spyOn(textureManager, 'addMainTexture').mockImplementation(async (_url, model) =>
      model.setMainTexture(_url, t.main),
    );
    vi.spyOn(t.subject, 'init').mockResolvedValue(undefined);
    vi.spyOn(t.subject, 'fitCameraToModel').mockResolvedValue(undefined);
    const onError = vi.fn();
    const controller = new ViewerController({ onError }, () => t.subject);
    await controller.init(document.createElement('canvas'));
    const chosen = { ...selection, highlight: highlight ?? null };
    const sync = async (models: ViewerModel[]) => {
      controller.sync(models, chosen);
      await controller.idle();
      await settle();
    };
    await sync(preview(both));
    controller.setPartsTextureMode('over-main');
    await settle();
    if (!highlight) expect(t.blending()).toBe(true);
    /** Off and on again: the blend is made from what the scene takes for shown. */
    const toggle = async () => {
      controller.setPartsTextureMode('as-is');
      controller.setPartsTextureMode('over-main');
      await settle();
    };
    const shows = () => t.model.getOtherTexture('parts')!.texture;
    const showsParts = () =>
      t.meshMaterials().every((m) => m.map !== t.main && partsBlendState(m)?.blend === true) && !!shows();
    /** What is shown with the mode off: every material draws the texture now held as `parts`, from `url`. */
    const showsFile = async (url: string) => {
      controller.setPartsTextureMode('as-is');
      const held = t.model.otherTextures.filter((other) => other.textureId === 'parts');
      expect(held.map((other) => other.texture)).toEqual([files.loaded.get(url)]);
      expect(t.meshMaterials().every((m) => m.map === files.loaded.get(url))).toBe(true);
    };
    return { ...t, ...files, controller, onError, sync, toggle, showsParts, showsFile };
  }

  it('removing another texture keeps the areas of the shown one over the main texture', async () => {
    const t = await shownInPreview();
    await t.sync(preview({ parts: '/a.png' }));
    await t.toggle();
    expect(t.blending()).toBe(true);
  });

  it('replacing another texture keeps them too', async () => {
    const t = await shownInPreview();
    await t.sync(preview({ ...both, 'parts-2': '/b2.png' }));
    await t.toggle();
    expect(t.blending()).toBe(true);
  });

  it('a new file of the shown texture is shown in its place', async () => {
    const t = await shownInPreview();
    const old = t.model.getOtherTexture('parts')!.texture;
    const freed = vi.spyOn(old, 'dispose');
    await t.sync(preview({ ...both, parts: '/a2.png' }));
    expect(t.load).toHaveBeenCalledWith('/a2.png', expect.anything(), expect.any(Function), expect.any(AbortSignal));
    expect(freed).toHaveBeenCalled();
    expect(t.showsParts()).toBe(true);
    await t.showsFile('/a2.png');
  });

  it.each([
    ['first', { parts: '/a2.png', 'parts-2': '/b2.png' }],
    ['second', { 'parts-2': '/b2.png', parts: '/a2.png' }],
  ])('both files replaced, the shown one listed %s: the new one is shown', async (_name, textures) => {
    const t = await shownInPreview();
    // The order of the previous props is the order of the removals.
    await t.sync(preview(textures, '/main.png').map((m) => ({ ...m, textures: [...m.textures!].reverse() })));
    await t.sync(preview(textures));
    await t.sync(preview({ ...textures, parts: '/a3.png', 'parts-2': '/b3.png' }));
    await t.showsFile('/a3.png');
    expect(t.model.getOtherTexture('parts-2')!.texture).toBe(t.loaded.get('/b3.png'));
    expect(t.onError).not.toHaveBeenCalled();
  });

  it('replaced while its first file is still loading: the new one is shown', async () => {
    const t = await shownInPreview();
    t.hold.add('/a2.png');
    t.controller.sync(preview({ ...both, parts: '/a2.png' }), selection);
    await vi.waitFor(() => expect(t.held.has('/a2.png')).toBe(true));
    t.controller.sync(preview({ ...both, parts: '/a3.png' }), selection);
    t.held.get('/a2.png')!();
    await t.controller.idle();
    await t.showsFile('/a3.png');
    expect(t.onError).not.toHaveBeenCalled();
  });

  it('a new file that fails to load: the main texture stays, the error is said once and nothing is asked for again', async () => {
    const t = await shownInPreview();
    t.broken.add('/a2.png');
    t.load.mockClear();
    await t.sync(preview({ ...both, parts: '/a2.png' }));
    await t.sync(preview({ ...both, parts: '/a2.png' }));
    expect(t.meshMaterials().every((m) => m.map === t.main)).toBe(true);
    expect(t.onError).toHaveBeenCalledTimes(1);
    expect(t.load).toHaveBeenCalledTimes(1);
  });

  it('a highlight whose areas texture got a new file is drawn again, from that file', async () => {
    const t = await shownInPreview({ textureId: 'parts', color: '#d22d40' });
    t.highlight.mockClear();
    const holdView = vi.spyOn(t.subject, 'holdView');
    await t.sync(preview({ ...both, parts: '/a2.png' }));
    expect(t.highlight).toHaveBeenCalledTimes(1);
    expect(t.highlight.mock.calls[0]![1]).toBe('parts');
    // No view to fly by: the camera stays.
    expect(holdView).not.toHaveBeenCalled();
    expect(t.model.getOtherTexture('parts')!.texture).toBe(t.loaded.get('/a2.png'));
  });

  it('a highlight is drawn again over a new main texture; another texture replaced leaves it alone', async () => {
    const t = await shownInPreview({ textureId: 'parts', color: '#d22d40' });
    t.highlight.mockClear();
    await t.sync(preview({ ...both, 'parts-2': '/b2.png' }));
    expect(t.highlight).not.toHaveBeenCalled();
    await t.sync(preview({ ...both, 'parts-2': '/b2.png' }, '/main2.png'));
    expect(t.highlight).toHaveBeenCalledTimes(1);
  });

  it('a new main texture leaves the shown areas texture on screen', async () => {
    const t = await shownInPreview();
    await t.sync(preview(both, '/main2.png'));
    expect(t.showsParts()).toBe(true);
  });

  it('removing the shown texture shows the main one', async () => {
    const t = await shownInPreview();
    await t.sync(preview({ 'parts-2': '/b.png' }));
    expect(t.meshMaterials().every((m) => m.map === t.main)).toBe(true);
    await t.toggle();
    expect(t.plain()).toBe(true);
  });

  it.each([
    ['the areas texture shown', false, true],
    ['with a highlight of it drawn', true, true],
    ['without a main texture', false, false],
  ])(
    'removing the shown texture, %s: the model lets it go and shows what it did before',
    async (_name, lit, hasMain) => {
      const t = setup();
      if (!hasMain) t.model.clearMainTexture();
      await t.subject.switchOtherTexture('m1', 'parts');
      if (hasMain) await t.over();
      if (lit) await t.subject.applyMaskToMainTexture('m1', 'parts', '#d22d40');
      const cover = t.meshMaterials()[0]!.map as THREE.DataTexture;
      const freed = vi.spyOn(t.parts, 'dispose');

      await t.subject.removeOtherTexture('m1', 'parts');

      expect(t.model.hasOtherTexture('parts')).toBe(false);
      expect(freed).toHaveBeenCalled();
      expect(t.meshMaterials().every((m) => m.map === (hasMain ? t.main : null))).toBe(true);
      expect(t.internals['lastSelectedTextureId']).toBeNull();
      // The blend's coverage of it goes too.
      if (hasMain && !lit) expect(cover.image.data).toBeNull();
    },
  );

  /** A second model with the same texture ids, not the one on screen. */
  function another(t: ReturnType<typeof setup>) {
    const other = new Model('m2', '/m2.glb');
    other.setMainTexture('/main.png', new THREE.Texture());
    other.addOtherTexture('parts', red());
    Object.assign(t.internals['modelManager'] as object, {
      findModel: (id: string) => (id === 'm1' ? t.model : other),
    });
    return other;
  }

  it.each([
    ['another texture', (s: ThreeJSScene) => s.removeOtherTexture('m2', 'parts')],
    ['the main texture', (s: ThreeJSScene) => s.removeMainTexture('m2')],
  ])('removing %s of another model keeps what is shown', async (_name, remove) => {
    const t = setup();
    another(t);
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    await remove(t.subject);
    await t.subject.setPartsTextureMode('as-is');
    await t.over();
    expect(t.blending()).toBe(true);
  });

  it('removing the main texture of the model on screen: the materials of the file at once, nothing blended', async () => {
    const t = setup();
    await t.subject.switchOtherTexture('m1', 'parts');
    await t.over();
    await t.subject.removeMainTexture('m1');
    const fromFile = () => t.meshMaterials().every((m) => m.map === null) && t.plain();
    expect(fromFile()).toBe(true);
    await t.subject.setPartsTextureMode('as-is');
    await t.over();
    expect(fromFile()).toBe(true);
    // A selection taken back asks for no earlier texture.
    const switched = vi.spyOn(t.internals['textureManager'] as TextureManager, 'switchOtherTexture');
    await t.subject.applyMaskToMainTexture('m1', null, null);
    expect(switched).not.toHaveBeenCalled();
  });
});

describe('#805 the swap of a replaced texture', () => {
  const red = () =>
    partsTexture([
      [210, 45, 64],
      [255, 255, 255],
    ]);
  const models = (parts: string, main = '/main.png'): ViewerModel[] => [
    { id: 'm1', url: '/m1.glb', mainTextureUrl: main, textures: [{ id: 'parts', url: parts }] },
  ];

  /** A controller over the scene of `setup`, texture `parts` chosen; downloads of `held` URLs wait. */
  async function shown(
    mode: 'as-is' | 'over-main',
    highlight: { textureId: string; color: string } | null = null,
    flipY = true,
  ) {
    const t = setup();
    // A glTF model says its textures are not flipped.
    if (!flipY) t.model.modelLoader!.userData['flipY'] = false;
    Object.assign(t.internals['modelManager'] as object, {
      loadModel: vi.fn(),
      showModelById: vi.fn(async () => ({ model: t.model, lastSelectedTextureId: null })),
      detachCurrent: vi.fn(),
    });
    const textureManager = t.internals['textureManager'] as TextureManager;
    const loaded = new Map<string, THREE.Texture>();
    const held = new Map<string, () => void>();
    const hold = new Set<string>();
    const failing = new Set<string>();
    vi.spyOn(textureManager, 'loadTextureWithAuth').mockImplementation(async (url, _auth, _progress, signal) => {
      // As the download: an abort ends the wait.
      if (hold.has(url))
        await new Promise<void>((resolve, reject) => {
          held.set(url, resolve);
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      if (failing.has(url)) throw new Error('500');
      const texture = url === '/main.png' ? t.main : red();
      loaded.set(url, texture);
      return texture;
    });
    // As loaded by the controller: it knows its file.
    t.parts.userData['url'] = '/a.png';
    vi.spyOn(t.subject, 'init').mockResolvedValue(undefined);
    vi.spyOn(t.subject, 'fitCameraToModel').mockResolvedValue(undefined);
    const ownLook = t.meshMaterials()[0]!.map;
    const onError = vi.fn();
    const controller = new ViewerController({ onError }, () => t.subject);
    await controller.init(document.createElement('canvas'));
    const selection = { activeModelId: 'm1', textureId: 'parts', highlight };
    controller.sync(models('/a.png'), selection);
    await controller.idle();
    if (mode === 'over-main') controller.setPartsTextureMode(mode);
    await settle();
    const first = t.meshMaterials()[0]!.map!;
    /** What a frame drawn now would show. */
    const frame = () => {
      const material = t.meshMaterials()[0]!;
      const state = partsBlendState(material);
      return { map: material.map!, blend: !!state?.blend };
    };
    /** Every frame that could be drawn while `run`: at each render and between any two tasks. */
    async function frames(run: () => void | Promise<void>) {
      const seen: ReturnType<typeof frame>[] = [];
      vi.spyOn(t.internals as { render: () => void }, 'render').mockImplementation(() => seen.push(frame()));
      let done = false;
      const sampling = (async () => {
        while (!done) {
          seen.push(frame());
          await new Promise((resolve) => setTimeout(resolve));
        }
      })();
      await run();
      await controller.idle();
      await settle();
      done = true;
      await sampling;
      return seen;
    }
    const sync = (parts: string, main?: string) => controller.sync(models(parts, main), selection);
    return { ...t, controller, onError, loaded, held, hold, failing, ownLook, first, frame, frames, sync, selection };
  }

  it('as it is: the old texture stays until the new one is drawn, then it is freed', async () => {
    const t = await shown('as-is');
    expect(t.first).toBe(t.parts);
    const freed = vi.spyOn(t.parts, 'dispose');
    t.hold.add('/a2.png');
    const seen = await t.frames(async () => {
      t.sync('/a2.png');
      await vi.waitFor(() => expect(t.held.has('/a2.png')).toBe(true));
      expect(t.frame().map).toBe(t.parts);
      expect(freed).not.toHaveBeenCalled();
      t.held.get('/a2.png')!();
    });
    const next = t.loaded.get('/a2.png')!;
    expect(seen.filter((f) => f.map !== t.parts && f.map !== next)).toEqual([]);
    expect(t.frame().map).toBe(next);
    expect(freed).toHaveBeenCalled();
    expect(t.model.otherTextures.filter((o) => o.textureId === 'parts').map((o) => o.texture)).toEqual([next]);
    expect(t.onError).not.toHaveBeenCalled();
  });

  it('over the main texture: the old blend stays until the new one is keyed', async () => {
    const t = await shown('over-main');
    expect(t.blending()).toBe(true);
    const oldCover = t.first as THREE.DataTexture;
    const seen = await t.frames(() => t.sync('/a2.png'));
    expect(seen.filter((f) => !f.blend || !(f.map instanceof THREE.DataTexture))).toEqual([]);
    expect(t.blending()).toBe(true);
    expect(t.frame().map).not.toBe(oldCover);
    expect(oldCover.image.data).toBeNull();
    // What is blended is the new file's: with the mode off, its texture is the map.
    t.controller.setPartsTextureMode('as-is');
    expect(t.frame().map).toBe(t.loaded.get('/a2.png'));
  });

  it('over the main texture, the new one flipped as the model samples it before it is keyed', async () => {
    const t = await shown('over-main', null, false);
    expect(t.frame().map.flipY).toBe(false);
    await t.frames(() => t.sync('/a2.png'));
    expect(t.frame().map.flipY).toBe(false);
  });

  it.each([
    ['its areas texture', '/a2.png', '/main.png'],
    ['the main texture', '/a.png', '/main2.png'],
  ])('a highlight stays on screen until it is drawn again over a new file of %s', async (_name, parts, main) => {
    const t = await shown('as-is', { textureId: 'parts', color: '#d22d40' });
    expect(t.first).toBeInstanceOf(THREE.CanvasTexture);
    t.highlight.mockClear();
    const seen = await t.frames(() => t.sync(parts, main));
    expect(seen.filter((f) => !(f.map instanceof THREE.CanvasTexture))).toEqual([]);
    expect(t.highlight).toHaveBeenCalledTimes(1);
  });

  it('a highlight taken back along with a new main texture shows the chosen texture', async () => {
    const t = await shown('as-is', { textureId: 'parts', color: '#d22d40' });
    await t.frames(() => t.controller.sync(models('/a.png', '/main2.png'), { activeModelId: 'm1', textureId: null }));
    expect(t.frame().map).toBe(t.loaded.get('/main2.png'));
  });

  it('a second new file while the first is still loading: the last one is shown, nothing else in between', async () => {
    const t = await shown('as-is');
    t.hold.add('/a2.png');
    const seen = await t.frames(async () => {
      t.sync('/a2.png');
      await vi.waitFor(() => expect(t.held.has('/a2.png')).toBe(true));
      t.sync('/a3.png');
      t.held.get('/a2.png')!();
    });
    const allowed = [t.parts, t.loaded.get('/a2.png'), t.loaded.get('/a3.png')];
    expect(seen.filter((f) => !allowed.includes(f.map))).toEqual([]);
    expect(t.frame().map).toBe(t.loaded.get('/a3.png'));
  });

  it('the old file again while the new one loads: the old one is shown in the end', async () => {
    const t = await shown('as-is');
    t.hold.add('/a2.png');
    await t.frames(async () => {
      t.sync('/a2.png');
      await vi.waitFor(() => expect(t.held.has('/a2.png')).toBe(true));
      t.sync('/a.png');
      t.held.get('/a2.png')!();
    });
    expect(t.frame().map).toBe(t.parts);
    expect(t.model.getOtherTexture('parts')!.texture).toBe(t.parts);
    expect(t.onError).not.toHaveBeenCalled();
  });

  it.each([
    ['an areas texture', (url: string) => models(url), null],
    [
      'the main texture under a highlight',
      (url: string) => models('/a.png', url),
      { textureId: 'parts', color: '#d22d40' },
    ],
  ])('two new files of %s, the later one downloaded first: it is the one shown', async (_name, props, lit) => {
    const t = await shown('as-is', lit);
    t.hold.add('/n1.png');
    t.controller.sync(props('/n1.png'), t.selection);
    await vi.waitFor(() => expect(t.held.has('/n1.png')).toBe(true));
    t.controller.sync(props('/n2.png'), t.selection);
    await settle();
    t.held.get('/n1.png')!();
    await t.controller.idle();
    // The given-up download ends on its own: not part of the queue.
    await settle();
    const [model] = props('/n2.png');
    expect(
      model!.mainTextureUrl === '/n2.png'
        ? t.model.mainTexture
        : t.model.getOtherTexture('parts')!.texture.userData['url'],
    ).toBe('/n2.png');
  });

  it('a new file that fails to load: the old one does not stay as if it were the model’s', async () => {
    const t = await shown('over-main');
    const freed = vi.spyOn(t.parts, 'dispose');
    vi.mocked((t.internals['textureManager'] as TextureManager).loadTextureWithAuth).mockRejectedValue(
      new Error('500'),
    );
    await t.frames(() => t.sync('/a2.png'));
    expect(t.model.hasOtherTexture('parts')).toBe(false);
    expect(freed).toHaveBeenCalled();
    expect(t.frame()).toEqual({ map: t.model.loadedMainTexture, blend: false });
    expect(t.onError).toHaveBeenCalledTimes(1);
  });

  it('another texture chosen while the new file is keyed: it stays', async () => {
    const t = await shown('over-main');
    t.hold.add('/a2.png');
    await t.frames(async () => {
      t.sync('/a2.png');
      await vi.waitFor(() => expect(t.held.has('/a2.png')).toBe(true));
      t.controller.sync(models('/a2.png'), { activeModelId: 'm1', textureId: null });
      t.held.get('/a2.png')!();
    });
    expect(t.frame()).toEqual({ map: t.model.loadedMainTexture, blend: false });
  });

  /** Model `m1` of {@link shown} with these files, beside a second model to leave it for. */
  const two = (textures: Record<string, string>, main = '/main.png'): ViewerModel[] => [
    {
      id: 'm1',
      url: '/m1.glb',
      mainTextureUrl: main,
      textures: Object.entries(textures).map(([id, url]) => ({ id, url })),
    },
    { id: 'm2', url: '/m2.glb' },
  ];
  const on = (activeModelId: string, textureId: string | null = 'parts') => ({
    activeModelId,
    textureId,
    highlight: null,
  });

  /**
   * A download that ends after it was given up (the picture was being decoded): `held` URLs ignore the abort. Then the
   * model is left for the other one and opened again.
   */
  async function cutAndBack(
    t: Awaited<ReturnType<typeof shown>>,
    url: string,
    textures: Record<string, string>,
    main?: string,
  ) {
    t.hold.add(url);
    t.controller.sync(two(textures, main), on('m1'));
    await vi.waitFor(() => expect(t.held.has(url)).toBe(true));
    t.controller.sync(two(textures, main), on('m2'));
    await settle();
    t.held.get(url)!();
    await t.controller.idle();
    await settle();
    t.hold.delete(url);
    t.controller.sync(two(textures, main), on('m1'));
    await t.controller.idle();
    await settle();
  }

  it.each([
    ['a new file of an areas texture', { parts: '/a2.png' }, '/main.png', '/a2.png', 'parts'],
    ['the first file of a texture', { parts: '/a.png', extra: '/e.png' }, '/main.png', '/e.png', 'extra'],
    ['a new main texture', { parts: '/a.png' }, '/main2.png', '/main2.png', ''],
  ])('%s, given up while it was decoded, is asked for again', async (_name, textures, main, url, id) => {
    const t = await shown('as-is');
    await cutAndBack(t, url, textures, main);
    expect(id ? t.model.getOtherTexture(id)?.texture : t.model.loadedMainTexture).toBe(t.loaded.get(url));
    expect(t.onError).not.toHaveBeenCalled();
  });

  it('a model left while the new file is keyed: nothing waits for the worker, and the file is asked for again', async () => {
    const t = await shown('over-main');
    const silent = fakePartsWorker('silent');
    workers.start = silent.start;
    t.controller.sync(two({ parts: '/a2.png' }), on('m1'));
    await vi.waitFor(() => expect(silent.requests).toHaveLength(1));
    t.controller.sync(two({ parts: '/a2.png' }), on('m2'));
    // Well inside the worker's 15 s.
    await t.controller.idle();
    expect(t.model.getOtherTexture('parts')!.texture).toBe(t.parts);
    workers.start = fakePartsWorker().start;
    t.controller.sync(two({ parts: '/a2.png' }), on('m1'));
    await t.controller.idle();
    await settle();
    expect(t.model.getOtherTexture('parts')!.texture.userData['url']).toBe('/a2.png');
  }, 4000);

  it('the coverage of a new file goes with its texture', async () => {
    const t = await shown('over-main');
    await t.frames(() => t.sync('/a2.png'));
    const cover = t.frame().map as THREE.DataTexture;
    expect(cover.image.data).toBeTruthy();
    t.controller.sync(two({}), on('m1', null));
    await t.controller.idle();
    await settle();
    expect(cover.image.data).toBeNull();
  });

  it.each([
    ['fails', () => Promise.reject(new Error('no worker'))],
    ['draws nothing', () => Promise.resolve(null)],
  ])(
    'a highlight drawn again over a new main texture that %s: the new main texture is shown',
    async (_name, redraw) => {
      const t = await shown('as-is', { textureId: 'parts', color: '#d22d40' });
      // As the real highlight: it says what it was drawn over.
      t.highlight.mockImplementationOnce(redraw);
      await t.frames(() => t.sync('/a.png', '/main2.png'));
      expect(t.frame().map).toBe(t.loaded.get('/main2.png'));
    },
  );

  it.each(['highlight', 'correctArea'] as const)(
    'the main texture removed under a %s: the area is drawn again without it',
    async (field) => {
      const t = await shown('as-is');
      const sync = (main: string) =>
        t.controller.sync(models('/a.png', main), {
          activeModelId: 'm1',
          textureId: null,
          [field]: { textureId: 'parts', color: '#d22d40' },
        });
      sync('/main.png');
      await t.controller.idle();
      t.highlight.mockClear();
      sync('');
      await t.controller.idle();
      expect(t.highlight).toHaveBeenCalledTimes(1);
      expect(t.frame().map).toBeInstanceOf(THREE.CanvasTexture);
    },
  );

  it('a result’s correct area alone stays on screen over a new main texture too', async () => {
    const t = await shown('as-is');
    const sync = (main?: string) =>
      t.controller.sync(models('/a.png', main), {
        activeModelId: 'm1',
        textureId: null,
        correctArea: { textureId: 'parts', color: '#d22d40' },
      });
    sync();
    await t.controller.idle();
    expect(t.frame().map).toBeInstanceOf(THREE.CanvasTexture);
    const seen = await t.frames(() => sync('/main2.png'));
    expect(seen.filter((f) => !(f.map instanceof THREE.CanvasTexture))).toEqual([]);
  });

  it('a new main texture does not draw a highlight over another texture chosen since', async () => {
    const t = await shown('as-is');
    const textures = { parts: '/a.png', 'parts-2': '/b.png' };
    const highlight = { textureId: 'parts', color: '#d22d40' };
    const sync = async (textureId: string, main?: string) => {
      t.controller.sync(two(textures, main), { activeModelId: 'm1', textureId, highlight });
      await t.controller.idle();
      await settle();
    };
    await sync('parts');
    await sync('parts-2');
    const other = t.frame().map;
    expect(other).toBe(t.model.getOtherTexture('parts-2')!.texture);
    t.highlight.mockClear();
    await sync('parts-2', '/main2.png');
    expect(t.highlight).not.toHaveBeenCalled();
    expect(t.frame().map).toBe(other);
  });

  it.each([
    ['an areas texture', { parts: '/a2.png' }, {}, '/a2.png'],
    ['the main texture', { parts: '/a.png' }, { parts: '/a.png' }, '/main2.png'],
  ])(
    '%s removed while its new file downloads: nothing waits for that',
    async (_name, during, after, url) => {
      const t = await shown('as-is');
      const main = url === '/main2.png';
      // As the real download: an abort ends it.
      vi.mocked((t.internals['textureManager'] as TextureManager).loadTextureWithAuth).mockImplementation(
        (file, _auth, _progress, signal) =>
          new Promise((_resolve, reject) => {
            t.held.set(file, () => undefined);
            signal!.addEventListener('abort', () => reject(signal!.reason as Error));
          }),
      );
      t.controller.sync(two(during, main ? url : undefined), on('m1'));
      await vi.waitFor(() => expect(t.held.has(url)).toBe(true));
      t.controller.sync(two(after, main ? '' : undefined), on('m1', null));
      // The download never ends.
      await t.controller.idle();
      expect(main ? t.model.mainTexture : t.model.getOtherTexture('parts')).toBeFalsy();
    },
    4000,
  );

  /** `parts` or the main texture, replaced by a file of the form and then put back to the stored one. */
  const kinds = [
    { kind: 'areas texture', chosen: 'parts' as string | null, other: null as string | null },
    { kind: 'main texture', chosen: null, other: 'parts' },
  ];
  const files = (kind: string, file: string): [string, string?] =>
    kind === 'areas texture' ? [file] : ['/a.png', file];
  const stored = (kind: string) => (kind === 'areas texture' ? '/a.png' : '/main.png');

  /** The replacement is shown; `choose` asks the viewer for another texture of the same files. */
  async function replacedBy(kind: string, chosen: string | null, mode: 'as-is' | 'over-main' = 'as-is') {
    const t = await shown(mode);
    Object.assign(t.selection, { textureId: chosen });
    let [parts, main] = files(kind, '/new.png');
    t.sync(parts, main);
    await t.controller.idle();
    await settle();
    const replacement = t.frame().map;
    const sync = (file: string, textureId = chosen) => {
      [parts, main] = files(kind, file);
      Object.assign(t.selection, { textureId });
      t.sync(parts, main);
    };
    const choose = async (textureId: string | null) => {
      Object.assign(t.selection, { textureId });
      t.sync(parts, main);
      await t.controller.idle();
      await settle();
    };
    return { ...t, replacement, syncFile: sync, choose };
  }

  describe.each(kinds)('the $kind back at its stored file', ({ kind, chosen, other }) => {
    it.each(['as-is', 'over-main'] as const)('fails to load, then a new file is shown at once (%s)', async (mode) => {
      const t = await replacedBy(kind, chosen, mode);
      t.failing.add(stored(kind));
      t.syncFile(stored(kind));
      await t.controller.idle();
      await settle();
      expect(t.onError).toHaveBeenCalled();
      expect(t.frame().map).not.toBe(t.replacement);

      t.syncFile('/newer.png');
      await t.controller.idle();
      await settle();

      const newer = t.loaded.get('/newer.png')!;
      const map = t.frame().map;
      // Over the main texture the areas are a blend of their coverage, not the picture itself.
      if (mode === 'over-main' && chosen) expect(t.frame().blend).toBe(true);
      else expect(map).toBe(newer);
    });

    it('its load cancelled: the removed file goes, and choosing the texture again loads it', async () => {
      const t = await replacedBy(kind, chosen);
      t.hold.add(stored(kind));
      t.syncFile(stored(kind));
      await settle();
      t.controller.cancelLoading();
      await t.controller.idle();
      await settle();
      expect(t.frame().map).not.toBe(t.replacement);

      t.hold.clear();
      t.loaded.delete(stored(kind));
      await t.choose(other);
      await t.choose(chosen);

      expect(t.loaded.has(stored(kind))).toBe(true);
      expect(t.frame().map).toBe(t.loaded.get(stored(kind)));
      expect(t.onError).not.toHaveBeenCalled();
    });
  });

  it('a failed file of the highlighted areas texture, then a new one: the area is drawn from it', async () => {
    const t = await shown('as-is', { textureId: 'parts', color: '#d22d40' });
    t.failing.add('/a2.png');
    t.sync('/a2.png');
    await t.controller.idle();
    await settle();
    const without = t.frame().map;
    const draw = vi.spyOn(t.subject, 'applyMaskToMainTexture');

    t.sync('/a3.png');
    await t.controller.idle();
    await settle();

    expect(draw).toHaveBeenCalled();
    expect(t.frame().map).not.toBe(t.loaded.get('/a3.png'));
    expect(t.frame().map).not.toBe(without);
  });

  /** The highlight of `parts` over the main texture, with `chosen` as the author's choice. */
  async function lit(chosen: string | null) {
    const t = await shown('as-is');
    Object.assign(t.selection, { textureId: chosen });
    t.sync('/a.png');
    Object.assign(t.selection, { highlight: { textureId: 'parts', color: '#d22d40' } });
    t.sync('/a.png');
    await t.controller.idle();
    await settle();
    // Drawn over the main texture, whatever is chosen.
    expect(t.frame().map).toBeInstanceOf(THREE.CanvasTexture);
    return t;
  }

  it.each([
    ['/a2.png', 'parts'],
    ['/a2.png', null],
    ['/main2.png', 'parts'],
    ['/main2.png', null],
  ])('a highlight on screen when the load of %s is cancelled, %s chosen: the old file is gone', async (url, chosen) => {
    const t = await lit(chosen);
    const composite = t.frame().map;
    const main = url === '/main2.png';
    t.hold.add(url);
    if (main) t.sync('/a.png', url);
    else t.sync(url);
    await settle();
    t.controller.cancelLoading();
    await t.controller.idle();
    await settle();

    // The chosen texture; the main one, or the file's own look where that is gone.
    expect(t.frame().map).not.toBe(composite);
    if (!main) expect(t.frame().map).toBe(t.main);
    else expect(t.frame().map).toBe(chosen ? t.model.getOtherTexture(chosen)!.texture : t.ownLook);
    expect(t.onError).not.toHaveBeenCalled();
  });

  it('a failed main texture under a highlight, main chosen: the file’s own look', async () => {
    const t = await lit(null);
    t.failing.add('/main2.png');
    t.sync('/a.png', '/main2.png');
    await t.controller.idle();
    await settle();

    expect(t.frame().map).toBe(t.ownLook);
  });

  it('cancelling on one model leaves what a model left before still holds', async () => {
    const t = await shown('as-is');
    const drop = vi.spyOn(t.subject, 'dropOutdatedTexture');
    t.hold.add('/a2.png');
    t.sync('/a2.png');
    await settle();
    const other = { id: 'm2', url: '/m2.glb', textures: [{ id: 'o', url: '/o.png' }] };
    const open = () => t.controller.sync([...models('/a2.png'), other], on('m2', 'o'));
    t.hold.add('/o.png');
    open();
    await settle();
    t.controller.cancelLoading();
    await t.controller.idle();

    expect(drop.mock.calls.filter(([modelId]) => modelId === 'm1')).toEqual([]);
  });
});
