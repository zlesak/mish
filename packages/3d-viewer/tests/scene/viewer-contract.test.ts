import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewerController, type ViewerModel } from '../../src/scene/ViewerController';

// New tests for the W9 Done checklist, through the real scene, model manager and loaders (only the WebGL renderer is
// replaced, jsdom has no WebGL): R16 Authorization header, cancelling downloads when the page is left, and
// mishappfrontend#77 (add → remove → add the same model → the model is in the scene).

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
const model: ViewerModel = { id: 'femur', url: '/api/models/femur/file' };

type FetchCall = { url: string; init: RequestInit };

/** fetch that answers with a small OBJ; `hold` keeps a response pending until its signal aborts or `release()`. */
function fakeFetch() {
  const calls: FetchCall[] = [];
  const held: Array<() => void> = [];
  let holdNext = 0;
  const fetchMock = vi.fn((url: string, init: RequestInit) => {
    calls.push({ url, init });
    const respond = () => new Response(OBJ, { status: 200 });
    if (holdNext > 0) {
      holdNext--;
      return new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        held.push(() => resolve(respond()));
      });
    }
    return Promise.resolve(respond());
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    calls,
    hold: (n = 1) => (holdNext += n),
    release: () => held.splice(0).forEach((r) => r()),
  };
}

async function viewer(getToken: () => string | null = () => 'token-123') {
  const onError = vi.fn();
  const controller = new ViewerController({ getToken, onError });
  const parent = document.createElement('div');
  const canvas = document.createElement('canvas');
  parent.append(canvas);
  document.body.append(parent);
  await controller.init(canvas);
  return { controller, onError };
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
});

describe('R16: authenticated downloads', () => {
  it('sends the token as Authorization: Bearer on the model request, never in the URL', async () => {
    const net = fakeFetch();
    const { controller } = await viewer();

    controller.sync([model], { activeModelId: 'femur' });
    await controller.idle();

    expect(net.calls).toHaveLength(1);
    expect(net.calls[0]!.url).toBe('/api/models/femur/file');
    expect(new Headers(net.calls[0]!.init.headers).get('Authorization')).toBe('Bearer token-123');
    expect(net.calls[0]!.url).not.toContain('token-123');
  });

  it('sends the token on texture requests too and none when there is no token', async () => {
    const net = fakeFetch();
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const element = originalCreateElement(tag);
      if (tag === 'img') {
        Object.defineProperty(element, 'src', { set: () => (element as HTMLImageElement).onload?.(new Event('load')) });
      }
      return element;
    }) as typeof document.createElement);
    const { controller } = await viewer();

    controller.sync([{ ...model, mainTextureUrl: '/api/models/femur/texture' }], { activeModelId: 'femur' });
    await controller.idle();
    const texture = net.calls.find((c) => c.url.endsWith('/texture'));
    expect(new Headers(texture?.init.headers).get('Authorization')).toBe('Bearer token-123');

    const anonymous = await viewer(() => null);
    anonymous.controller.sync([{ id: 'x', url: '/x.obj' }], { activeModelId: 'x' });
    await anonymous.controller.idle();
    expect(new Headers(net.calls.at(-1)!.init.headers).has('Authorization')).toBe(false);
  });

  it('cancels the download when the page is left (dispose) and does not report it as an error', async () => {
    const net = fakeFetch();
    net.hold();
    const { controller, onError } = await viewer();

    controller.sync([model], { activeModelId: 'femur' });
    await vi.waitFor(() => expect(net.calls).toHaveLength(1));
    const signal = net.calls[0]!.init.signal!;
    expect(signal.aborted).toBe(false);

    controller.dispose();
    await controller.idle();

    expect(signal.aborted).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('mishappfrontend#77: a model added again after removal is shown', () => {
  it('add → remove → add the same model → the model is in the scene', async () => {
    fakeFetch();
    const { controller } = await viewer();

    controller.sync([model], { activeModelId: 'femur' });
    await controller.idle();
    expect(controller.getDebugState()).toMatchObject({
      currentModelId: 'femur',
      sceneContainsCurrentModelLoader: true,
    });

    controller.sync([], { activeModelId: null });
    await controller.idle();
    expect(controller.getDebugState()).toMatchObject({ currentModelId: null, sceneChildrenCount: 1 });

    controller.sync([model], { activeModelId: 'femur' });
    await controller.idle();
    expect(controller.getDebugState()).toMatchObject({
      currentModelId: 'femur',
      hasCurrentModelLoader: true,
      sceneContainsCurrentModelLoader: true,
      sceneChildrenCount: 2,
    });
  });

  it('removed while still downloading and added again: the new load wins, the old one is cancelled', async () => {
    const net = fakeFetch();
    net.hold();
    const { controller, onError } = await viewer();

    controller.sync([model], { activeModelId: 'femur' });
    await vi.waitFor(() => expect(net.calls).toHaveLength(1));
    controller.sync([], { activeModelId: null });
    controller.sync([model], { activeModelId: 'femur' });
    await controller.idle();

    expect(net.calls[0]!.init.signal!.aborted).toBe(true);
    expect(net.calls).toHaveLength(2);
    expect(onError).not.toHaveBeenCalled();
    expect(controller.getDebugState()).toMatchObject({
      currentModelId: 'femur',
      sceneContainsCurrentModelLoader: true,
      sceneChildrenCount: 2,
    });
  });
  it('the same id with a new file in one update (remove + add at once) is shown again', async () => {
    const net = fakeFetch();
    const { controller } = await viewer();

    controller.sync([model], { activeModelId: 'femur' });
    await controller.idle();
    controller.sync([{ ...model, url: '/api/models/femur/file?v=2' }], { activeModelId: 'femur' });
    await controller.idle();

    expect(net.calls.map((c) => c.url)).toEqual(['/api/models/femur/file', '/api/models/femur/file?v=2']);
    expect(controller.getDebugState()).toMatchObject({
      currentModelId: 'femur',
      sceneContainsCurrentModelLoader: true,
    });
  });
});
