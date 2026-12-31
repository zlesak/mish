import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Model } from '../../src/scene/Model';
import { ModelManager } from '../../src/scene/ModelManager';
import { SceneSetup } from '../../src/scene/SceneSetup';
import type { ViewPose } from '../../src/scene/ThreeJSScene';
import { TextureManager } from '../../src/scene/TextureManager';
import { ViewerController, type ViewerModel } from '../../src/scene/ViewerController';

// What is in the scene, and what is downloaded for it, while a model is being opened (#702). The real scene, only the renderer is replaced.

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
const a: ViewerModel = { id: 'a', url: '/a.obj' };
const b: ViewerModel = { id: 'b', url: '/b.obj', mainTextureUrl: '/b.png' };

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    const element = createElement(tag);
    if (tag === 'img') {
      Object.defineProperty(element, 'src', { set: () => (element as HTMLImageElement).onload?.(new Event('load')) });
    }
    return element;
  }) as typeof document.createElement);
});

/** Files answer at once; those in `hanging` wait for `answer()`, those in `broken` answer 500. */
function files(...hanging: string[]) {
  const asked: string[] = [];
  const broken = new Set<string>();
  const waiting: Array<() => void> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, { signal }: RequestInit) => {
      asked.push(url);
      const response = () => new Response(OBJ, { status: broken.has(url) ? 500 : 200 });
      if (!hanging.includes(url)) return Promise.resolve(response());
      return new Promise<Response>((resolve, reject) => {
        signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        waiting.push(() => resolve(response()));
      });
    }),
  );
  const answer = () => {
    hanging.length = 0;
    waiting.splice(0).forEach((done) => done());
  };
  return { asked, broken, answer, hanging };
}

type Internals = {
  scene: {
    scene: THREE.Scene;
    rig: { camera: THREE.PerspectiveCamera };
    getView(): ViewPose;
    setView(view: ViewPose): void;
    holds(id: string): boolean;
    modelManager: { findModel(id: string): Model | null };
  };
};

async function viewer() {
  const onModelRendered = vi.fn();
  const onError = vi.fn();
  const controller = new ViewerController({ onModelRendered, onError, quietErrors: true });
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  await controller.init(canvas);
  const scene = () => (controller as unknown as Internals).scene;
  /** The models with an object in the scene. */
  const drawn = () => scene().scene.children.filter((child) => !(child as THREE.Light).isLight).length;
  const open = (id: string) => controller.sync([a, b], { activeModelId: id });
  const askedFor = (asked: string[], url: string) => vi.waitFor(() => expect(asked).toContain(url));
  return { controller, scene, drawn, open, askedFor, onModelRendered, onError };
}

async function onA(net: ReturnType<typeof files>) {
  const view = await viewer();
  view.open('a');
  await view.controller.idle();
  expect(view.drawn()).toBe(1);
  net.asked.length = 0;
  return view;
}

describe('the stage while another model is opened', () => {
  it.each(['/b.png', '/b.obj'])(
    'is empty while %s is downloaded, also after "Zrušit", and takes A back',
    async (file) => {
      const net = files(file);
      const { controller, scene, drawn, open, askedFor, onModelRendered } = await onA(net);

      open('b');
      expect(drawn()).toBe(0);
      expect(scene().holds('a')).toBe(false);
      await askedFor(net.asked, file);
      controller.cancelLoading();
      await controller.idle();
      expect(drawn()).toBe(0);
      expect(onModelRendered.mock.calls).toEqual([['a']]);

      open('a');
      await controller.idle();
      expect(scene().holds('a')).toBe(true);
      expect(drawn()).toBe(1);
    },
  );

  it.each(['/b.png', '/b.obj'])('stays without A when %s fails', async (file) => {
    const net = files();
    net.broken.add(file);
    const { controller, scene, open } = await onA(net);

    open('b');
    await controller.idle();

    expect(scene().holds('a')).toBe(false);
    expect(scene().scene.children.filter((c) => !(c as THREE.Light).isLight)).toHaveLength(file === '/b.png' ? 1 : 0);
  });

  it('drops the area still waiting to be focused, before anything of the next one arrives', async () => {
    const net = files('/b.png', '/b.obj');
    const { open } = await onA(net);
    const dropped = vi.spyOn(TextureManager.prototype, 'cancelPendingFocus');

    open('b');

    expect(dropped).toHaveBeenCalled();
  });

  it('does not get A back from a file still being processed, and keeps nothing of it', async () => {
    let done!: () => void;
    const gate = new Promise<void>((resolve) => (done = resolve));
    const manager = ModelManager.prototype as unknown as { loadObjModel: (...args: unknown[]) => Promise<unknown> };
    const original = manager.loadObjModel;
    const spy = vi.spyOn(manager, 'loadObjModel').mockImplementationOnce(async function (this: unknown, ...args) {
      await gate;
      return original.apply(this, args);
    });
    files('/b.png');
    const { controller, scene, drawn, onModelRendered } = await viewer();
    const pictured = { ...a, mainTextureUrl: '/a.png' };
    controller.sync([pictured, b], { activeModelId: 'a' });
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());

    controller.sync([pictured, b], { activeModelId: 'b' });
    done();
    await new Promise((resolve) => setTimeout(resolve, 20));

    const left = scene().modelManager.findModel('a') as unknown as { baseMaterialsByMeshId: Map<string, unknown> };
    expect(left.baseMaterialsByMeshId.size).toBe(0);
    expect(drawn()).toBe(0);
    expect(onModelRendered).not.toHaveBeenCalled();
  });

  it('frees the materials and the geometry of a model left while it is parsed', async () => {
    let done!: () => void;
    const gate = new Promise<void>((resolve) => (done = resolve));
    const manager = ModelManager.prototype as unknown as { loadObjModel: (...args: unknown[]) => Promise<unknown> };
    const original = manager.loadObjModel;
    const freed = { geometry: 0, material: 0 };
    let meshes = 0;
    const spy = vi.spyOn(manager, 'loadObjModel').mockImplementationOnce(async function (this: unknown, ...args) {
      const object = (await original.apply(this, args)) as THREE.Object3D;
      object.traverse((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh) return;
        meshes += 1;
        mesh.geometry.addEventListener('dispose', () => (freed.geometry += 1));
        (mesh.material as THREE.Material).addEventListener('dispose', () => (freed.material += 1));
      });
      await gate;
      return object;
    });
    files();
    const { controller, open } = await viewer();
    open('a');
    await vi.waitFor(() => expect(meshes).toBe(1));

    open('b');
    done();
    await controller.idle();

    expect(spy).toHaveBeenCalled();
    expect(freed).toEqual({ geometry: 1, material: 1 });
  });

  it('a model left while its first frame is awaited is not said to be drawn', async () => {
    const frames: FrameRequestCallback[] = [];
    files('/b.png');
    const { controller, scene, open, onModelRendered } = await viewer();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    open('a');
    await vi.waitFor(() => expect(scene().holds('a')).toBe(true));

    open('b');
    await vi.waitFor(() => {
      frames.splice(0).forEach((frame) => frame(0));
      expect(controller.getDebugState().currentModelId).toBeNull();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    frames.splice(0).forEach((frame) => frame(0));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(onModelRendered).not.toHaveBeenCalled();
  });

  it('keeps the direction of a view turned by hand, also turned while the stage is empty', async () => {
    const net = files('/b.png');
    const { controller, scene, open, askedFor } = await onA(net);
    const turn = (x: number, y: number, z: number) => {
      const { target } = scene().getView();
      // As a drag does: a running flight stops.
      scene().setView({ position: target.clone().add(new THREE.Vector3(x, y, z)), target });
    };
    turn(3, 0, 0);
    open('b');
    await askedFor(net.asked, '/b.png');
    turn(0, 2, 2);
    net.answer();
    await controller.idle();

    // The flight's end: the clock jumps past it, the render loop draws the frame.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const { position, target } = scene().getView();
    const direction = position.clone().sub(target).normalize();
    expect(direction.distanceTo(new THREE.Vector3(0, 1, 1).normalize())).toBeLessThan(1e-6);
    // Landed: as far as the fit of the model puts the camera, not the 2√2 it was turned to.
    const drawn = scene().scene.children.find((child) => !(child as THREE.Light).isLight)!;
    const box = new THREE.Box3().setFromObject(drawn);
    const fit = SceneSetup.fitCameraToBox(scene().rig.camera, { target }, box, 1.2, direction);
    expect(position.distanceTo(fit.targetPos)).toBeLessThan(1e-6);
  });
});

describe('the file of an opened model', () => {
  it('is downloaded while its textures are, and the model is drawn when both are there', async () => {
    const net = files('/b.png');
    const { controller, scene, open, askedFor } = await onA(net);

    open('b');
    await askedFor(net.asked, '/b.obj');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(scene().holds('b')).toBe(false);

    net.answer();
    await controller.idle();
    expect(scene().holds('b')).toBe(true);
  });

  it('that fails ends the textures still on the way; they are asked for again when the model is opened', async () => {
    const net = files('/b.png');
    net.broken.add('/b.obj');
    const { controller, scene, open, onError } = await onA(net);

    open('b');
    await controller.idle();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![1]).toMatchObject({ modelId: 'b', stale: undefined });

    net.broken.clear();
    net.answer();
    net.asked.length = 0;
    open('a');
    open('b');
    await controller.idle();

    expect(net.asked).toEqual(expect.arrayContaining(['/b.obj', '/b.png']));
    expect(scene().holds('b')).toBe(true);
    expect(scene().modelManager.findModel('b')!.loadedMainTexture).not.toBeNull();
  });

  it('that fails after it was asked for again leaves that request its textures', async () => {
    const net = files('/b.obj', '/b.png');
    net.broken.add('/b.obj');
    const { controller, scene, open, askedFor, onError } = await onA(net);
    open('b');
    await askedFor(net.asked, '/b.obj');

    const again = controller.showModel('b');
    // The first answer is the failure, the one after it the file.
    onError.mockImplementation(() => net.broken.clear());
    net.answer();
    await again;
    await controller.idle();

    expect(scene().holds('b')).toBe(true);
    expect(scene().modelManager.findModel('b')!.loadedMainTexture).not.toBeNull();
  });

  it('"Zrušit" while only a texture is missing leaves the model off the stage', async () => {
    const net = files('/b.png');
    const { controller, drawn, open, askedFor, onError } = await onA(net);
    open('b');
    await askedFor(net.asked, '/b.obj');
    await new Promise((resolve) => setTimeout(resolve, 20));

    controller.cancelLoading();
    await controller.idle();

    expect(drawn()).toBe(0);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('the address of the main texture changing while the old one downloads', () => {
  it('ends the old download, and the new picture is the one on the model', async () => {
    const net = files('/b.png');
    const { controller, scene, open, askedFor, onError } = await onA(net);
    open('b');
    await askedFor(net.asked, '/b.png');

    controller.sync([a, { ...b, mainTextureUrl: '/b2.png' }], { activeModelId: 'b' });
    await askedFor(net.asked, '/b2.png');
    await controller.idle();
    // The old answer, if anything still waited for it.
    net.answer();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(scene().holds('b')).toBe(true);
    expect(scene().modelManager.findModel('b')!.mainTexture).toBe('/b2.png');
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('a cancelled file load', () => {
  // A failed file ends the textures of its model; a cancelled one must not end those asked for since.
  it('does not count as failed: a texture asked for with the next file still arrives', async () => {
    const net = files('/b.obj');
    const { controller, scene, open, askedFor, onError } = await onA(net);
    open('b');
    await askedFor(net.asked, '/b.obj');

    net.hanging.length = 0;
    void controller.removeModel('b');
    void controller.loadModel('/b.obj', 'b', false, null);
    void controller.addMainTexture('/b.png', 'b');
    await controller.idle();

    expect(scene().modelManager.findModel('b')!.loadedMainTexture).not.toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('a texture removed and put back while it is downloaded', () => {
  it('is downloaded again and on the model', async () => {
    const net = files('/b.png');
    const { controller, scene, open, askedFor } = await onA(net);
    open('b');
    await askedFor(net.asked, '/b.png');

    void controller.removeMainTexture('b');
    void controller.addMainTexture('/b.png', 'b');
    net.answer();
    await controller.idle();

    expect(net.asked.filter((url) => url === '/b.png')).toHaveLength(2);
    expect(scene().modelManager.findModel('b')!.loadedMainTexture).not.toBeNull();
  });
});

describe('one picture as the main texture and as an areas texture (a quiz question)', () => {
  const question: ViewerModel = {
    id: 'q',
    url: '/q.obj',
    mainTextureUrl: '/q.png',
    textures: [{ id: 'mask', url: '/q.png' }],
  };

  it.each(['shown at once', 'opened later'])('is asked for once, %s', async (when) => {
    const net = files();
    const { controller, scene } = await viewer();
    if (when === 'opened later') controller.sync([a, question], { activeModelId: 'a' });
    controller.sync([a, question], { activeModelId: 'q' });
    await controller.idle();

    expect(net.asked.filter((url) => url === '/q.png')).toHaveLength(1);
    const model = scene().modelManager.findModel('q')!;
    expect(model.getOtherTexture('mask')!.texture.image).toBe(model.loadedMainTexture!.image);
    // Each is freed by itself.
    expect(model.getOtherTexture('mask')!.texture).not.toBe(model.loadedMainTexture);
  });

  it('that fails as the main texture is asked for again as the areas texture', async () => {
    const net = files();
    net.broken.add('/q.png');
    const { controller, onError } = await viewer();
    controller.sync([question], { activeModelId: 'q' });
    await controller.idle();

    expect(net.asked.filter((url) => url === '/q.png')).toHaveLength(2);
    expect(onError).toHaveBeenCalledTimes(2);
  });
});

// A canvas in a box of no size (folded away, not yet in the page) is drawn at the size of the window meanwhile (#879).
describe('a model that arrives while the scene has no size', () => {
  async function sizeless() {
    const net = files('/a.obj');
    const box = document.createElement('div');
    let size = { w: 0, h: 0 };
    Object.defineProperty(box, 'clientWidth', { get: () => size.w });
    Object.defineProperty(box, 'clientHeight', { get: () => size.h });
    const canvas = document.createElement('canvas');
    box.append(canvas);
    document.body.append(box);
    const controller = new ViewerController({ quietErrors: true });
    await controller.init(canvas);
    controller.sync([a], { activeModelId: 'a' });
    await vi.waitFor(() => expect(net.asked).toContain('/a.obj'));
    net.answer();
    await controller.idle();
    const scene = () => (controller as unknown as Internals).scene;
    const distance = () => scene().getView().position.distanceTo(scene().getView().target);
    // A portrait box: the whole model needs a longer distance than in the window.
    const show = () => {
      size = { w: 300, h: 900 };
      window.dispatchEvent(new Event('resize'));
    };
    return { controller, scene, distance, show, canvas };
  }

  it('is fitted to the window once the scene has one', async () => {
    const { distance, show } = await sizeless();
    const inWindow = distance();
    show();
    expect(distance()).toBeGreaterThan(inWindow * 1.5);
  });

  it('keeps a camera the user has taken meanwhile', async () => {
    const { distance, show, canvas } = await sizeless();
    const inWindow = distance();
    canvas.setPointerCapture = () => undefined;
    canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1 }));
    show();
    expect(distance()).toBeCloseTo(inWindow);
  });
});
