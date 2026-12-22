// #577: what was under way when the viewer goes away stops: nothing is drawn, logged or reported for it. Only the
// renderer, the mask worker and the image decoder are replaced; the frustum check of the fake renderer is three's own.
import { waitFor } from '@testing-library/react';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithI18n } from '../i18n';
import { ModelViewer } from '../../src/react/ModelViewer';
import { AREA_HIGHLIGHTED_MARK } from '../../src/scene/ThreeJSScene';

const render = vi.hoisted(() => vi.fn());

vi.mock('../../src/scene/SceneSetup', async (importOriginal) => {
  const { SceneSetup } = await importOriginal<typeof import('../../src/scene/SceneSetup')>();
  return {
    SceneSetup: {
      ...SceneSetup,
      createRenderer: (canvas: HTMLCanvasElement) => ({
        domElement: canvas,
        render,
        setSize: vi.fn(),
        setPixelRatio: vi.fn(),
        setAnimationLoop: vi.fn(),
        dispose: vi.fn(),
        forceContextLoss: vi.fn(),
      }),
    },
  };
});

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
const models = [
  {
    id: 'femur',
    url: '/femur/file',
    mainTextureUrl: '/femur/main',
    textures: [{ id: 'a', url: '/femur/a' }],
  },
];
const area = { textureId: 'a', color: '#ff0000', label: 'Hlavice' };

/** Answers only when told to; a terminated worker delivers nothing, as in a browser. */
class MaskWorker {
  static all: MaskWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: unknown = null;
  terminated = false;
  request: { mainData: ArrayBuffer } | null = null;
  constructor() {
    MaskWorker.all.push(this);
  }
  postMessage(request: { mainData: ArrayBuffer }) {
    this.request = request;
  }
  terminate() {
    this.terminated = true;
  }
  answer() {
    if (!this.terminated) this.onmessage?.({ data: { mainData: new ArrayBuffer(16) } });
  }
}

const reported: unknown[] = [];
const collect = (event: Event) => reported.push((event as CustomEvent).detail);
let error: ReturnType<typeof vi.spyOn>;

/** Every file answers with `status`, except those in `hanging`, which wait (and reject when aborted). */
function network(hanging: string[] = [], failing: string[] = []) {
  const fetch = vi.fn(
    (url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        if (failing.includes(url)) resolve(new Response('', { status: 500 }));
        else if (!hanging.includes(url)) resolve(new Response(OBJ));
      }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

beforeEach(() => {
  MaskWorker.all = [];
  reported.length = 0;
  render.mockImplementation((scene: THREE.Object3D) => {
    const frustum = new THREE.Frustum();
    scene.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) frustum.intersectsObject(child as THREE.Mesh);
    });
  });
  vi.stubGlobal('Worker', MaskWorker);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:texture');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  const create = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
    const element = create(tag);
    if (tag !== 'img') return element;
    Object.defineProperties(element, {
      width: { value: 2 },
      height: { value: 2 },
      src: { set: () => (element as HTMLImageElement).onload?.(new Event('load')) },
    });
    return element;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
    putImageData: vi.fn(),
    getExtension: () => null,
    getImageData: () => ({ data: new Uint8ClampedArray(16) }),
  } as never);
  error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  window.addEventListener('mish:viewer-failure', collect);
});
afterEach(() => window.removeEventListener('mish:viewer-failure', collect));

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

const show = (onError = vi.fn(), highlighted: typeof area | null = null) =>
  renderWithI18n(
    <ModelViewer
      models={models}
      activeModelId="femur"
      areas={[area]}
      highlightedArea={highlighted}
      detectWebGL2={() => true}
      onError={onError}
    />,
  );

describe('ModelViewer left while busy', () => {
  it('stops an area highlight being drawn', async () => {
    network();
    performance.clearMarks(AREA_HIGHLIGHTED_MARK);
    const onError = vi.fn();
    const view = await show(onError, area);
    await waitFor(() => expect(MaskWorker.all[0]?.request).toBeTruthy());

    view.unmount();
    const frames = render.mock.calls.length;
    await settle();
    expect(MaskWorker.all[0]!.terminated).toBe(true);
    MaskWorker.all[0]!.answer();
    await settle();

    expect(render.mock.calls).toHaveLength(frames);
    expect(performance.getEntriesByName(AREA_HIGHLIGHTED_MARK)).toHaveLength(0);
    expect(error).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(reported).toEqual([]);
  });

  it.each(['/femur/main', '/femur/a'])('does not log the cancelled download of %s', async (url) => {
    const fetch = network([url]);
    const onError = vi.fn();
    const view = await show(onError);
    await waitFor(() => expect(fetch.mock.calls.map(([called]) => called)).toContain(url));

    view.unmount();
    await settle();

    expect(error).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(reported).toEqual([]);
  });

  it('does not log the download cancelled because a new version replaced the model', async () => {
    const fetch = network(['/femur/main']);
    const onError = vi.fn();
    const view = await show(onError);
    await waitFor(() => expect(fetch.mock.calls.map(([called]) => called)).toContain('/femur/main'));

    view.update(
      <ModelViewer
        models={[{ ...models[0]!, version: 2 }]}
        activeModelId="femur"
        detectWebGL2={() => true}
        onError={onError}
      />,
    );
    await settle();

    expect(error).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(reported).toEqual([]);
  });

  it('draws nothing when left while the token for another model is awaited', async () => {
    network();
    let held: Promise<string> | null = null;
    let release: (token: string) => void = () => undefined;
    const getToken = vi.fn(() => held ?? 'token');
    const onError = vi.fn();
    const onModelRendered = vi.fn();
    const both = [
      { id: 'femur', url: '/femur/file' },
      { id: 'tibia', url: '/tibia/file' },
    ];
    const viewer = (active: string) => (
      <ModelViewer
        models={both}
        activeModelId={active}
        getToken={getToken}
        detectWebGL2={() => true}
        onError={onError}
        onModelRendered={onModelRendered}
      />
    );
    const view = await renderWithI18n(viewer('femur'));
    await waitFor(() => expect(onModelRendered).toHaveBeenCalledWith('femur'));

    held = new Promise<string>((resolve) => (release = resolve));
    const asked = getToken.mock.calls.length;
    view.update(viewer('tibia'));
    await waitFor(() => expect(getToken.mock.calls.length).toBeGreaterThan(asked));
    view.unmount();
    const frames = render.mock.calls.length;
    release('token');
    await settle();

    expect(render.mock.calls).toHaveLength(frames);
    expect(onModelRendered.mock.calls).toEqual([['femur']]);
    expect(error).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(reported).toEqual([]);
  });

  it('still logs, tells the host of and reports a texture that nobody cancelled', async () => {
    network([], ['/femur/main']);
    const onError = vi.fn();
    await show(onError);

    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(error).toHaveBeenCalledWith('Error loading texture:', expect.objectContaining({ status: 500 }));
    await waitFor(() => expect(reported).toEqual([{ kind: 'download', errorName: 'DownloadError', status: 500 }]));
  });
});
