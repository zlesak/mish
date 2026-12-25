import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_VIEW_DIRECTION } from '../../src/scene/CameraActions';
import { Model } from '../../src/scene/Model';
import {
  scenePose,
  PICTURE_HEIGHT,
  PICTURE_MARGIN,
  PICTURE_MAX_BYTES,
  PICTURE_WIDTH,
  straightRows,
  takeModelPicture,
  type PictureState,
} from '../../src/scene/modelPicture';
import type { PictureOptions, PictureResult } from '../../src/scene/types';

type Encoded = { type: string; size: number };

/** What the browser's encoder gives for a type and quality. */
let encoder: (type: string, quality?: number) => Encoded | null;
let asked: [string, number | undefined][];

beforeEach(() => {
  asked = [];
  encoder = (type) => ({ type, size: 1000 });
  vi.stubGlobal(
    'ImageData',
    class {
      constructor(readonly data: Uint8ClampedArray) {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ putImageData: vi.fn() } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type, quality) => {
    asked.push([type!, quality]);
    done(encoder(type!, quality as number) as Blob | null);
  });
});

/** A renderer that keeps what it was asked to draw; every pixel it reads back is `pixel`. */
function fakeRenderer() {
  const drawn: { meshes: THREE.Mesh[]; camera: THREE.PerspectiveCamera; maps: (THREE.Texture | null)[] }[] = [];
  const state = { lost: false, pixel: 255, target: null as unknown, alpha: 0.5, throws: false };
  const renderer = {
    getContext: () => ({ isContextLost: () => state.lost }),
    getRenderTarget: () => state.target,
    setRenderTarget: (target: unknown) => void (state.target = target),
    getClearColor: (color: THREE.Color) => color.set(0x123456),
    getClearAlpha: () => state.alpha,
    setClearColor: (_color: unknown, alpha: number) => void (state.alpha = alpha),
    render: (scene: THREE.Scene, camera: THREE.PerspectiveCamera) => {
      if (state.throws) throw new Error('out of memory');
      scene.updateMatrixWorld();
      const meshes = scene.children.filter((child): child is THREE.Mesh => (child as THREE.Mesh).isMesh);
      drawn.push({
        meshes,
        camera,
        maps: meshes.map((mesh) => (mesh.material as THREE.MeshStandardMaterial).map),
      });
    },
    readRenderTargetPixels: (...args: unknown[]) => void (args.at(-1) as Uint8Array).fill(state.pixel),
  };
  return { renderer: renderer as unknown as THREE.WebGLRenderer, drawn, state };
}

/** A long box away from the origin, with a texture of its file. */
function shownModel(offset = new THREE.Vector3(3, -2, 1)) {
  const model = new Model('m', '/m.glb');
  const file = new THREE.Texture();
  file.flipY = false;
  const geometry = new THREE.BoxGeometry(1, 6, 0.5).translate(offset.x, offset.y, offset.z);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map: file }));
  const object = new THREE.Group().add(mesh);
  model.modelLoader = object;
  return { model, mesh, file, object };
}

function setup(offset?: THREE.Vector3) {
  const shown = shownModel(offset);
  const gl = fakeRenderer();
  const state: PictureState = {
    scene: {},
    queue: Promise.resolve(),
    wanted: { url: '/m.glb' },
    drawn: {
      renderer: gl.renderer,
      model: shown.model,
      pose: { position: new THREE.Vector3(3, -2, 11), target: new THREE.Vector3(3, -2, 1) },
    },
  };
  const now = { state };
  const take = (options?: PictureOptions) => takeModelPicture(() => now.state, now.state, options);
  return { ...shown, ...gl, now, take };
}

const picture = (result: PictureResult) => {
  if ('error' in result) throw new Error(result.error);
  return result;
};

/** The box around the model in the picture, in the camera's screen coordinates (−1 to 1). */
function onScreen(mesh: THREE.Mesh, camera: THREE.PerspectiveCamera) {
  camera.updateMatrixWorld();
  const box = new THREE.Box2();
  const vertex = new THREE.Vector3();
  for (let i = 0; i < mesh.geometry.attributes['position']!.count; i++) {
    vertex.fromBufferAttribute(mesh.geometry.attributes['position']!, i).applyMatrix4(mesh.matrixWorld).project(camera);
    box.expandByPoint(new THREE.Vector2(vertex.x, vertex.y));
  }
  return box;
}

describe('takeModelPicture: the automatic picture (#674)', () => {
  it('looks from the default view, in the middle of what the model covers, with the margin on the long side', async () => {
    const t = setup();
    t.now.state.wanted = { url: '/m.glb', version: 3 };
    const files = { model: '/m.glb', mainTexture: null, version: 3 };
    expect(picture(await t.take())).toMatchObject({ view: null, files });

    const { camera, meshes } = t.drawn[0]!;
    expect(camera.aspect).toBeCloseTo(PICTURE_WIDTH / PICTURE_HEIGHT);
    const direction = camera.getWorldDirection(new THREE.Vector3()).negate();
    DEFAULT_VIEW_DIRECTION.forEach((value, i) => expect(direction.getComponent(i)).toBeCloseTo(value));
    const box = onScreen(meshes[0]!, camera);
    // The long side of this box is its height: exact there, near enough across.
    expect(box.min.y).toBeCloseTo(-box.max.y);
    expect(box.min.x).toBeCloseTo(-box.max.x, 1);
    expect(Math.max(box.max.x, box.max.y)).toBeCloseTo(1 - 2 * PICTURE_MARGIN);
  });

  it('is the same wherever the camera of the screen is and whatever texture is shown there', async () => {
    const t = setup();
    const main = new THREE.Texture();
    const areas = new THREE.Texture();
    t.model.setMainTexture('/main.png', main);
    t.model.addOtherTexture('areas', areas);
    t.model.applyTexture(main);
    await t.take();
    t.model.applyTexture(areas);
    t.now.state.drawn!.pose = { position: new THREE.Vector3(50, 0, 0), target: new THREE.Vector3() };
    const onScreenMaterial = t.mesh.material;
    await t.take();

    expect(t.drawn[1]!.camera.position).toEqual(t.drawn[0]!.camera.position);
    expect(t.drawn.map((d) => d.maps[0])).toEqual([main, main]);
    // What is on screen is as it was.
    expect(t.mesh.material).toBe(onScreenMaterial);
    expect((t.mesh.material as THREE.MeshStandardMaterial).map).toBe(areas);
  });

  it('a main texture never shown is drawn as the file samples', async () => {
    const t = setup();
    const main = new THREE.Texture();
    t.model.setMainTexture('/main.png', main);
    await t.take();
    expect(main.flipY).toBe(false);
    expect(t.drawn[0]!.maps).toEqual([main]);
  });

  it('a main texture that is on screen is not uploaded again', async () => {
    const t = setup();
    const main = new THREE.Texture();
    t.model.setMainTexture('/main.png', main);
    t.model.applyTexture(main);
    const version = main.version;
    await t.take();
    expect(main.version).toBe(version);
  });

  it('without a main texture it is the look of the file', async () => {
    const t = setup();
    const areas = new THREE.Texture();
    t.model.addOtherTexture('areas', areas);
    t.model.applyTexture(areas);
    await t.take();
    expect(t.drawn[0]!.maps).toEqual([t.file]);
    expect((t.mesh.material as THREE.MeshStandardMaterial).map).toBe(areas);
  });

  it('frees what it made and leaves the renderer as it was', async () => {
    const t = setup();
    const target = vi.spyOn(THREE.WebGLRenderTarget.prototype, 'dispose');
    const material = vi.spyOn(THREE.Material.prototype, 'dispose');
    const geometry = vi.spyOn(t.mesh.geometry, 'dispose');
    await t.take();
    expect(target).toHaveBeenCalledTimes(1);
    expect(material.mock.contexts).toContain(t.drawn[0]!.meshes[0]!.material);
    expect(material.mock.contexts).not.toContain(t.mesh.material);
    expect(geometry).not.toHaveBeenCalled();
    expect(t.state).toMatchObject({ target: null, alpha: 0.5 });
  });
});

describe('takeModelPicture: what the automatic picture covers (#674)', () => {
  const taken = async (arrange: (t: ReturnType<typeof setup>) => void, offset = new THREE.Vector3()) => {
    const t = setup(offset);
    arrange(t);
    picture(await t.take());
    return t.drawn[0]!;
  };
  /** Where the camera is, seen from `middle`, and what it takes in of the depth. */
  const placed = ({ camera }: { camera: THREE.PerspectiveCamera }, middle: THREE.Vector3) => [
    ...camera.position.clone().sub(middle).toArray(),
    ...camera.quaternion.toArray(),
    camera.near,
    camera.far,
  ];

  it.each([
    [0, 0, -5],
    [0, 0, -500],
    [500, 0, 0],
    [100, 100, -300],
    [1e5, -1e5, -1e5],
  ])('is the same for the model moved to %d, %d, %d', async (...at) => {
    const offset = new THREE.Vector3(...at);
    const home = placed(await taken(() => undefined), new THREE.Vector3());
    const moved = await taken(() => undefined, offset);
    placed(moved, offset).forEach((value, i) => expect(value).toBeCloseTo(home[i]!, 6));
    const box = onScreen(moved.meshes[0]!, moved.camera);
    expect(box.max.y).toBeCloseTo(1 - 2 * PICTURE_MARGIN);
    expect(box.min.y).toBeCloseTo(2 * PICTURE_MARGIN - 1);
  });

  /** The camera of a model whose only mesh is a box `height` high at the origin. */
  const boxCamera = (height: number) =>
    taken((t) => {
      t.mesh.geometry.dispose();
      t.mesh.geometry = new THREE.BoxGeometry(1, height, 0.5);
    });
  const sameAs = (a: THREE.PerspectiveCamera, b: THREE.PerspectiveCamera) =>
    a.position.toArray().forEach((value, i) => expect(value).toBeCloseTo(b.position.getComponent(i), 6));

  it('counts every instance of an instanced mesh, and frees the copy', async () => {
    const free = vi.spyOn(THREE.InstancedMesh.prototype, 'dispose');
    let original!: THREE.InstancedMesh;
    const instanced = await taken((t) => {
      // Two halves of the 6 high box, as instances.
      original = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 3, 0.5), t.mesh.material, 2);
      original.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, -1.5, 0));
      original.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 1.5, 0));
      t.object.remove(t.mesh);
      t.object.add(original);
    });
    sameAs(instanced.camera, (await boxCamera(6)).camera);
    expect(free.mock.contexts).toContain(instanced.meshes[0]);
    expect(free.mock.contexts).not.toContain(original);
  });

  it('counts the vertices where the morph targets of the mesh put them', async () => {
    const morphed = await taken((t) => {
      const geometry = new THREE.BoxGeometry(1, 3, 0.5);
      geometry.morphAttributes['position'] = [new THREE.BoxGeometry(1, 6, 0.5).attributes['position']!];
      t.mesh.geometry = geometry;
      t.mesh.updateMorphTargets();
      t.mesh.morphTargetInfluences![0] = 1;
    });
    sameAs(morphed.camera, (await boxCamera(6)).camera);
  });

  it('leaves out what is hidden', async () => {
    const hidden = await taken((t) => {
      const group = new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 50, 0)));
      group.visible = false;
      t.object.add(group);
    });
    expect(hidden.meshes).toHaveLength(1);
    sameAs(hidden.camera, (await boxCamera(6)).camera);
  });

  it('goes through the model for the materials once, however many meshes it has', async () => {
    const walks = async (count: number) => {
      const t = setup();
      for (let i = 1; i < count; i++) t.object.add(t.mesh.clone());
      t.model.setMainTexture('/main.png', new THREE.Texture());
      const walk = vi.spyOn(t.object, 'traverse');
      picture(await t.take());
      expect(t.drawn[0]!.meshes).toHaveLength(count);
      return walk.mock.calls.length;
    };
    expect(await walks(5)).toBe(await walks(1));
  });
});

describe('takeModelPicture: a view of its own (#674)', () => {
  it('takes the camera of the screen and gives a view that draws the same picture again', async () => {
    const t = setup();
    const own = picture(await t.take({ view: 'shown' }));
    expect(own.view).toEqual({ position: [0, 0, 10], target: [0, 0, 0] });
    await t.take({ view: own.view });
    expect(t.drawn[1]!.camera.position).toEqual(new THREE.Vector3(3, -2, 11));
  });

  it('gives the camera of the scene for a view, the inverse of what it says of the screen', async () => {
    const t = setup();
    const own = picture(await t.take({ view: 'shown' }));
    expect(scenePose(t.model, own.view!)).toEqual({
      position: new THREE.Vector3(3, -2, 11),
      target: new THREE.Vector3(3, -2, 1),
    });
    t.object.clear();
    expect(scenePose(t.model, own.view!)).toBeNull();
  });

  it('the view on screen asked for while another model was there is stale', async () => {
    const t = setup();
    const before = { ...t.now.state, drawn: { ...t.now.state.drawn!, model: shownModel().model } };
    await expect(takeModelPicture(() => t.now.state, before, { view: 'shown' })).resolves.toEqual({ error: 'stale' });
    expect(t.drawn).toHaveLength(0);
  });

  it('counts the view from the middle of the model, so a file centred elsewhere looks the same', async () => {
    const view = { position: [0, 0, 10] as [number, number, number], target: [0, 1, 0] as [number, number, number] };
    const t = setup(new THREE.Vector3());
    expect(picture(await t.take({ view })).view).toEqual(view);
    expect(t.drawn[0]!.camera.position.toArray()).toEqual([0, 0, 10]);
    const moved = setup(new THREE.Vector3(7, 0, 0));
    await moved.take({ view });
    expect(moved.drawn[0]!.camera.position.toArray()).toEqual([7, 0, 10]);
  });
});

describe('takeModelPicture: the file (#674)', () => {
  const encoded = async (give: typeof encoder) => {
    encoder = give;
    return setup().take();
  };

  it('is WebP, with less quality until it fits', async () => {
    const result = await encoded((type, quality) => ({ type, size: quality! > 0.7 ? PICTURE_MAX_BYTES + 1 : 500 }));
    expect(picture(result).picture).toEqual({ type: 'image/webp', size: 500 });
    expect(asked).toHaveLength(3);
  });

  it('is the PNG a browser without WebP gives', async () => {
    const result = await encoded(() => ({ type: 'image/png', size: PICTURE_MAX_BYTES }));
    expect(picture(result).picture.type).toBe('image/png');
    expect(asked).toHaveLength(1);
  });

  it('rounds the colours of a PNG over the limit, not its transparency, at the same size', async () => {
    const painted: number[][] = [];
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({
      putImageData: (image: { data: Uint8ClampedArray }) => painted.push([...image.data.slice(0, 4)]),
    } as never);
    const result = await encoded(() => ({ type: 'image/png', size: PICTURE_MAX_BYTES + (asked.length < 2 ? 1 : 0) }));
    expect(picture(result).picture.size).toBe(PICTURE_MAX_BYTES);
    expect(asked).toHaveLength(2);
    expect(painted).toHaveLength(2);
    expect(painted[1]![3]).toBe(painted[0]![3]);
    expect(painted[1]!.slice(0, 3)).toEqual(painted[0]!.slice(0, 3).map((v) => Math.min(255, Math.round(v / 8) * 8)));
  });

  it.each([
    ['a PNG over the limit with its colours rounded twice', 'image/png', 3],
    ['a WebP over it at every quality', 'image/webp', 3],
  ])('%s is too large', async (_name, type, tries) => {
    await expect(encoded(() => ({ type, size: PICTURE_MAX_BYTES + 1 }))).resolves.toEqual({ error: 'too-large' });
    expect(asked).toHaveLength(tries);
  });

  it('an encoder that gives nothing is a failure', async () => {
    await expect(encoded(() => null)).resolves.toEqual({ error: 'failed' });
  });
});

describe('takeModelPicture: no picture (#674)', () => {
  it('waits for what is loading, also for what is queued meanwhile', async () => {
    const t = setup();
    let finish!: () => void;
    const later = new Promise<void>((resolve) => (finish = resolve));
    const first = Promise.resolve().then(() => void (t.now.state = { ...t.now.state, queue: later }));
    t.now.state = { ...t.now.state, queue: first };
    const result = t.take();
    await new Promise((resolve) => setTimeout(resolve));
    expect(t.drawn).toHaveLength(0);
    finish();
    picture(await result);
    expect(t.drawn).toHaveLength(1);
  });

  it('a signal ends the wait', async () => {
    const t = setup();
    t.now.state = { ...t.now.state, queue: new Promise(() => undefined) };
    const stop = new AbortController();
    const result = t.take({ signal: stop.signal });
    stop.abort();
    await expect(result).resolves.toEqual({ error: 'aborted' });
    await expect(t.take({ signal: stop.signal })).resolves.toEqual({ error: 'aborted' });
  });

  it.each<[string, (t: ReturnType<typeof setup>) => void]>([
    ['no-model', (t) => (t.now.state.drawn = null)],
    ['texture', (t) => (t.now.state.wanted = { url: '/m.glb', mainTextureUrl: '/main.png' })],
    ['context-lost', (t) => (t.state.lost = true)],
    ['failed', (t) => (t.state.pixel = 0)],
  ])('says %s', async (error, arrange) => {
    const t = setup();
    arrange(t);
    await expect(t.take()).resolves.toEqual({ error });
  });

  it('a renderer that throws is a failure, not a rejection, and is left as it was', async () => {
    const t = setup();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    t.state.throws = true;
    await expect(t.take()).resolves.toEqual({ error: 'failed' });
    expect(t.state).toMatchObject({ target: null, alpha: 0.5 });
  });

  it.each<[string, Partial<PictureState>]>([
    ['the viewer closed', { scene: null, drawn: null }],
    ['another scene', { scene: {} }],
    ['another model', { wanted: { url: '/other.glb' } }],
    ['another version', { wanted: { url: '/m.glb', version: 2 } }],
    ['another main texture', { wanted: { url: '/m.glb', mainTextureUrl: '/new.png' } }],
  ])('%s while it waits or encodes is stale', async (_name, change) => {
    const waiting = setup();
    const before = waiting.now.state;
    const result = waiting.take();
    waiting.now.state = { ...before, ...change };
    await expect(result).resolves.toEqual({ error: 'stale' });

    const encoding = setup();
    encoder = (type) => {
      encoding.now.state = { ...encoding.now.state, ...change };
      return { type, size: 1 };
    };
    await expect(encoding.take()).resolves.toEqual({ error: 'stale' });
  });
});

describe('straightRows', () => {
  it('turns the rows over and takes the alpha out of the colour of an edge pixel, in linear light', () => {
    // Bottom row: half-covered white (188 is 0.5 of the light in sRGB); top row: opaque.
    const out = straightRows(new Uint8Array([188, 188, 188, 128, 10, 20, 30, 255]), 1, 2)!;
    expect([...out.slice(0, 4)]).toEqual([10, 20, 30, 255]);
    expect(out[4]).toBeGreaterThanOrEqual(254);
    expect(out[7]).toBe(128);
  });

  it('is null when nothing was drawn', () => {
    expect(straightRows(new Uint8Array(8), 1, 2)).toBeNull();
  });
});
