import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelManager } from '../../src/scene/ModelManager';
import { ViewerController, type ViewerModel } from '../../src/scene/ViewerController';

// What is in the scene while another model is being opened (#702). The real scene, only the renderer is replaced.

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
    camera: THREE.PerspectiveCamera;
    controls: { target: THREE.Vector3 };
    cameraAnimation: { active: boolean; targetPos: THREE.Vector3; controlsTargetTarget: THREE.Vector3 };
    holds(id: string): boolean;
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
      const { controller, scene, drawn, open, askedFor } = await onA(net);

      open('b');
      expect(drawn()).toBe(0);
      expect(scene().holds('a')).toBe(false);
      await askedFor(net.asked, file);
      controller.cancelLoading();
      await controller.idle();
      expect(drawn()).toBe(0);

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

  it('does not get A back from a file still being processed', async () => {
    let done!: () => void;
    const gate = new Promise<void>((resolve) => (done = resolve));
    const manager = ModelManager.prototype as unknown as { loadObjModel: (...args: unknown[]) => Promise<unknown> };
    const original = manager.loadObjModel;
    const spy = vi.spyOn(manager, 'loadObjModel').mockImplementationOnce(async function (this: unknown, ...args) {
      await gate;
      return original.apply(this, args);
    });
    files('/b.png');
    const { drawn, open, onModelRendered } = await viewer();
    open('a');
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());

    open('b');
    done();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(drawn()).toBe(0);
    expect(onModelRendered).not.toHaveBeenCalled();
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
      const { camera, controls, cameraAnimation } = scene();
      // As a drag does: a running flight stops.
      cameraAnimation.active = false;
      camera.position.copy(controls.target).add(new THREE.Vector3(x, y, z));
    };
    turn(3, 0, 0);
    open('b');
    await askedFor(net.asked, '/b.png');
    turn(0, 2, 2);
    net.answer();
    await controller.idle();

    const { targetPos, controlsTargetTarget } = scene().cameraAnimation;
    const direction = targetPos.clone().sub(controlsTargetTarget).normalize();
    expect(direction.distanceTo(new THREE.Vector3(0, 1, 1).normalize())).toBeLessThan(1e-6);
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
