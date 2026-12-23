// VO-03, FE-07: what the viewer reports to the shell's RUM (the `mish:failure` event). Only the WebGL renderer is
// replaced, as in ModelViewer.test.tsx; scene, loaders and downloads are real.
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithI18n } from '../i18n';
import { ModelViewer } from '../../src/react/ModelViewer';
import { StageViewer } from '../../src/react/StageViewer';
import { ThreeJSScene } from '../../src/scene/ThreeJSScene';
import { ViewerController } from '../../src/scene/ViewerController';

const broken = vi.hoisted(() => ({ renderer: false, areaList: false }));
const canvases: HTMLCanvasElement[] = [];

vi.mock('../../src/scene/SceneSetup', async (importOriginal) => {
  const { SceneSetup } = await importOriginal<typeof import('../../src/scene/SceneSetup')>();
  return {
    SceneSetup: {
      ...SceneSetup,
      createRenderer: (canvas: HTMLCanvasElement) => {
        if (broken.renderer) throw new Error('Error creating WebGL context.');
        canvases.push(canvas);
        return {
          domElement: canvas,
          render: vi.fn(),
          setSize: vi.fn(),
          setPixelRatio: vi.fn(),
          setAnimationLoop: vi.fn(),
          dispose: vi.fn(),
          // The real one loses the context, which fires the event on the canvas.
          forceContextLoss: vi.fn(() => canvas.dispatchEvent(new Event('webglcontextlost'))),
        };
      },
    },
  };
});

vi.mock('../../src/react/AreaList', async (importOriginal) => {
  const { AreaList } = await importOriginal<typeof import('../../src/react/AreaList')>();
  return {
    AreaList: (props: Parameters<typeof AreaList>[0]) => {
      if (broken.areaList) throw new TypeError('cannot read /api/models/femur?token=abc of Jan Novák');
      return <AreaList {...props} />;
    },
  };
});

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
const models = [
  {
    id: 'femur',
    url: '/api/models/femur/file',
    mainTextureUrl: '/api/models/femur/texture',
    textures: [
      { id: 'a', url: '/api/models/femur/a' },
      { id: 'b', url: '/api/models/femur/b' },
    ],
  },
];

const reported: unknown[] = [];
const collect = (event: Event) => reported.push((event as CustomEvent).detail);

/** Every download answers the same way; `'hang'` waits (and rejects when aborted). */
function network(answer: number | 'offline' | 'hang' | 'garbage') {
  const fetch = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        if (answer === 'offline') reject(new TypeError('Failed to fetch'));
        else if (answer === 'garbage') resolve(new Response(`glTF${'x'.repeat(40)}`));
        else if (answer !== 'hang') resolve(new Response(answer === 200 ? OBJ : '', { status: answer }));
      }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

beforeEach(() => {
  broken.renderer = false;
  broken.areaList = false;
  reported.length = 0;
  canvases.length = 0;
  window.addEventListener('mish:failure', collect);
  // Frames stay on the real clock, below.
  const [realSetTimeout, realClearTimeout] = [setTimeout, clearTimeout];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => realSetTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => realClearTimeout(id));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  // A failure that leaving could cause waits before it is sent (reportFailure.ts): the tests move that clock.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  window.removeEventListener('mish:failure', collect);
  window.dispatchEvent(new Event('pagehide'));
  window.dispatchEvent(new Event('pageshow'));
});

/** What happens at once, happens: downloads answer, effects run; nothing held is sent yet. */
const pause = () => vi.advanceTimersByTimeAsync(50);
/** Long enough for anything held to have been sent. */
const settle = async () => {
  await pause();
  await vi.advanceTimersByTimeAsync(31_000);
};
const leave = (...events: Array<'beforeunload' | 'pagehide' | 'pageshow'>) =>
  events.forEach((name) => window.dispatchEvent(new Event(name)));

/** Downloads that answer only when told to, and do not heed an abort: a step that fails after it was cancelled. */
function lateNetwork() {
  const requests: Array<{ url: string; answer: (status: number) => void }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (url: string) =>
        new Promise<Response>((resolve) =>
          requests.push({ url, answer: (status) => resolve(new Response('', { status })) }),
        ),
    ),
  );
  return requests;
}

/** StrictMode at the root, so effects really run twice. */
const strict = { reactStrictMode: true };

function viewer(extra: Partial<Parameters<typeof ModelViewer>[0]> = {}) {
  return (
    <ModelViewer
      models={models}
      activeModelId="femur"
      areas={[{ textureId: 'a', color: '#ff0000', label: 'Hlavice' }]}
      modelName="Stehenní kost"
      detectWebGL2={() => true}
      {...extra}
    />
  );
}

const show = (extra: Partial<Parameters<typeof ModelViewer>[0]> = {}) => renderWithI18n(viewer(extra), strict);

describe('ModelViewer reports its failures', () => {
  it('a refused download once, however many files failed, and again after a retry that fails', async () => {
    network(500);
    const onError = vi.fn();
    await show({ onError });
    const retry = await screen.findByRole('button', { name: 'Zkusit znovu' });
    await settle();
    const failure = { kind: 'download', errorName: 'DownloadError', status: 500 };
    expect(reported).toEqual([failure]);
    // The model and its textures each failed; the host hears of each, RUM of one failure.
    expect(onError.mock.calls.length).toBeGreaterThan(1);

    await userEvent.click(retry);
    await waitFor(() => expect(reported).toHaveLength(2));
    await settle();
    expect(reported).toEqual([failure, failure]);
  });

  it('a lost network as a download', async () => {
    network('offline');
    await show();
    await screen.findByRole('button', { name: 'Zkusit znovu' });
    await settle();
    expect(reported).toEqual([{ kind: 'download', errorName: 'TypeError', status: undefined }]);
  });

  it('a file that cannot be parsed, without its text', async () => {
    network('garbage');
    await show({ models: [{ id: 'femur', url: '/api/models/femur/file.glb' }] });
    await screen.findByRole('button', { name: 'Zkusit znovu' });
    await settle();
    expect(reported).toEqual([{ kind: 'load', errorName: expect.any(String), status: undefined }]);
  });

  it('a scene that cannot start, once', async () => {
    network(200);
    broken.renderer = true;
    await show();
    await settle();
    expect(reported).toEqual([{ kind: 'load', errorName: 'Error', status: undefined }]);
  });

  it('a render error once, with the class only', async () => {
    network('hang');
    broken.areaList = true;
    const onError = vi.fn();
    await show({ onError });
    await screen.findByRole('button', { name: 'Zkusit znovu' });
    await settle();
    expect(reported).toEqual([{ kind: 'render', errorName: 'TypeError', status: undefined }]);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('a browser without WebGL 2 once', async () => {
    await show({ detectWebGL2: () => false });
    expect(reported).toEqual([{ kind: 'webgl-unavailable', errorName: 'Error', status: undefined }]);
  });

  it('a lost context, but not the one dispose forces', async () => {
    network(200);
    const { unmount } = await show({ onModelRendered: () => undefined });
    await waitFor(() => expect(canvases.length).toBeGreaterThan(0));
    await settle();
    const canvas = screen.getByRole('application') as HTMLCanvasElement;
    canvas.dispatchEvent(new Event('webglcontextlost'));
    await settle();
    expect(reported).toEqual([{ kind: 'webgl-lost', errorName: 'Error', status: undefined }]);
    unmount();
    await settle();
    expect(reported).toHaveLength(1);
  });

  it('nothing for a cancelled download', async () => {
    const fetch = network('hang');
    await show();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await userEvent.click(await screen.findByRole('button', { name: 'Zrušit načítání' }));
    await screen.findByRole('button', { name: 'Načíst znovu' });
    await settle();
    expect(reported).toEqual([]);
  });

  it('nothing when the viewer is disposed while loading', async () => {
    const fetch = network('hang');
    const { unmount } = await show();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    unmount();
    await settle();
    expect(reported).toEqual([]);
  });

  it('nothing for a file that is gone (the "not available" state)', async () => {
    network(404);
    await show();
    await screen.findAllByText('Model teď není dostupný');
    await settle();
    expect(reported).toEqual([]);
  });

  it('nothing while the page is being left', async () => {
    network('offline');
    window.dispatchEvent(new Event('pagehide'));
    await show();
    await screen.findByRole('button', { name: 'Zkusit znovu' });
    await settle();
    expect(reported).toEqual([]);
  });

  it('nothing for a failure that arrives after the viewer is gone', async () => {
    const requests = lateNetwork();
    const { unmount } = await show();
    await waitFor(() => expect(requests.length).toBeGreaterThan(0));
    unmount();
    requests.forEach((request) => request.answer(500));
    await settle();
    expect(reported).toEqual([]);
  });

  it.each([
    ['another model', { id: 'tibia', url: '/api/models/tibia/file' }],
    ['a new version of the model', { id: 'femur', url: '/api/models/femur/file', version: '2' }],
  ])('the failure of %s, after a late one of the model shown before', async (_name, next) => {
    const requests = lateNetwork();
    const first = { id: 'femur', url: '/api/models/femur/old', mainTextureUrl: '/api/models/femur/texture' };
    const { update } = await show({ models: [first] });
    // Its texture and its file are asked for together.
    await waitFor(() => expect(requests).toHaveLength(2));
    update(viewer({ models: [next], activeModelId: next.id }));
    requests[0]!.answer(500);
    requests[1]!.answer(200);
    await waitFor(() => expect(requests).toHaveLength(3));
    requests[2]!.answer(503);
    await screen.findByRole('button', { name: 'Zkusit znovu' });
    await settle();
    expect(reported.map((detail) => (detail as { status: number }).status)).toEqual([500, 503]);
  });

  it('the failure of another model, after a highlight of the model shown before failed late', async () => {
    // A highlight is not a load of its model: nothing cancels it when the model is removed.
    let fail: (error: Error) => void = () => undefined;
    const highlight = vi
      .spyOn(ThreeJSScene.prototype, 'applyMaskToMainTexture')
      .mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
    const requests = lateNetwork();
    const first = { id: 'femur', url: '/api/models/femur/file', textures: [{ id: 'a', url: '/api/models/femur/a' }] };
    const area = { textureId: 'a', color: '#ff0000', label: 'Hlavice' };
    const { update } = await show({ models: [first], highlightedArea: area });
    await waitFor(() => expect(requests).toHaveLength(2));
    for (const request of requests) request.answer(404);
    await waitFor(() => expect(highlight).toHaveBeenCalled());
    const next = { id: 'tibia', url: '/api/models/tibia/file' };
    update(viewer({ models: [next], activeModelId: next.id, highlightedArea: null }));
    fail(new TypeError('the worker died'));
    await waitFor(() => expect(requests).toHaveLength(3));
    requests[2]!.answer(503);
    await screen.findByRole('button', { name: 'Zkusit znovu' });
    await settle();
    // The HTTP answer is sent at once, the failed highlight a moment later.
    expect(reported.map((detail) => (detail as { errorName: string }).errorName).sort()).toEqual([
      'DownloadError',
      'TypeError',
    ]);
  });

  it('and works on when the report itself fails', async () => {
    network(500);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const dispatch = window.dispatchEvent.bind(window);
    vi.spyOn(window, 'dispatchEvent').mockImplementation((event) => {
      if (event.type === 'mish:failure') throw new Error('reporting broke');
      return dispatch(event);
    });
    const onError = vi.fn();
    await show({ onError });
    expect(await screen.findByRole('button', { name: 'Zkusit znovu' })).toBeTruthy();
    expect(onError).toHaveBeenCalled();
  });
});

describe('leaving the page while a model downloads', () => {
  const lost = { kind: 'download', errorName: 'TypeError', status: undefined };

  /** A model that is downloading; `fail()` cuts the connection. */
  async function downloading(extra: Partial<Parameters<typeof ModelViewer>[0]> = {}) {
    const fails: Array<() => void> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((_resolve, reject) => fails.push(() => reject(new TypeError('cut'))))),
    );
    const view = await show({ models: [{ id: 'femur', url: '/api/models/femur/file' }], ...extra });
    await waitFor(() => expect(fails.length).toBeGreaterThan(0));
    const fail = async () => {
      fails.splice(0).forEach((cut) => cut());
      await pause();
    };
    return { ...view, fail };
  }

  it('sends nothing when the failure comes before pagehide', async () => {
    const { fail } = await downloading();
    await fail();
    leave('pagehide');
    await settle();
    expect(reported).toEqual([]);
  });

  it('sends nothing when the failure comes after beforeunload and the next page is slow', async () => {
    const { fail } = await downloading();
    leave('beforeunload');
    await fail();
    await vi.advanceTimersByTimeAsync(10_000);
    leave('pagehide');
    await settle();
    expect(reported).toEqual([]);
  });

  it('sends nothing old after a return from the back/forward cache, and reports what fails then', async () => {
    const { fail } = await downloading();
    await fail();
    leave('pagehide', 'pageshow');
    await settle();
    expect(reported).toEqual([]);
    await userEvent.click(await screen.findByRole('button', { name: 'Zkusit znovu' }));
    await settle();
    await fail();
    await settle();
    expect(reported).toEqual([lost]);
  });

  it('reports, later, a failure after a leave the user cancelled', async () => {
    const { fail } = await downloading();
    leave('beforeunload');
    await fail();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reported).toEqual([]);
    await settle();
    expect(reported).toEqual([lost]);
  });

  it('waits only a moment again, half a minute after a leave the user cancelled', async () => {
    const { fail } = await downloading();
    leave('beforeunload');
    await vi.advanceTimersByTimeAsync(31_000);
    await fail();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reported).toEqual([lost]);
  });

  it('counts the half minute from the last beforeunload', async () => {
    const { fail } = await downloading();
    leave('beforeunload');
    await vi.advanceTimersByTimeAsync(20_000);
    leave('beforeunload');
    await vi.advanceTimersByTimeAsync(20_000);
    await fail();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reported).toEqual([]);
    await settle();
    expect(reported).toEqual([lost]);
  });

  it('reports a lost connection once on a page that stays, a moment later', async () => {
    const { fail } = await downloading();
    await fail();
    expect(reported).toEqual([]);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reported).toEqual([lost]);
    await settle();
    expect(reported).toEqual([lost]);
  });

  it('sends nothing when beforeunload comes only after the failure and the next page is slow', async () => {
    const { fail } = await downloading();
    await fail();
    leave('beforeunload');
    await vi.advanceTimersByTimeAsync(10_000);
    leave('pagehide');
    await settle();
    expect(reported).toEqual([]);
  });

  it.each([
    ['the viewer is disposed', (view: Awaited<ReturnType<typeof downloading>>) => view.unmount()],
    [
      'another model is shown',
      (view: Awaited<ReturnType<typeof downloading>>) =>
        view.update(viewer({ models: [{ id: 'tibia', url: '/api/models/tibia/file' }], activeModelId: 'tibia' })),
    ],
  ])('still reports it when %s right after', async (_name, act) => {
    const view = await downloading();
    await view.fail();
    act(view);
    await settle();
    expect(reported).toEqual([lost]);
  });

  it('drops a scene that could not start', async () => {
    broken.renderer = true;
    network(200);
    await show();
    await pause();
    leave('pagehide');
    await settle();
    expect(reported).toEqual([]);
  });

  it('drops a context lost on the way out', async () => {
    network(200);
    await show();
    await pause();
    screen.getByRole('application').dispatchEvent(new Event('webglcontextlost'));
    leave('pagehide');
    await settle();
    expect(reported).toEqual([]);
  });

  it('sends an HTTP answer at once: leaving causes none', async () => {
    network(500);
    await show();
    await screen.findByRole('button', { name: 'Zkusit znovu' });
    leave('pagehide');
    expect(reported).toEqual([{ kind: 'download', errorName: 'DownloadError', status: 500 }]);
  });
});

describe('StageViewer reports its failures', () => {
  const stage = (detectWebGL2: () => boolean, onError = vi.fn(), url = '/stage/model.glb', textureUrl?: string) =>
    renderWithI18n(
      <StageViewer
        model={{ url, ...(textureUrl ? { textureUrl } : {}) }}
        secondsPerTurn={null}
        detectWebGL2={detectWebGL2}
        onError={onError}
      />,
      strict,
    );

  it('a failed download once', async () => {
    network(503);
    const onError = vi.fn();
    // The model and its texture both fail: still one event.
    await stage(() => true, onError, undefined, '/stage/texture.jpg');
    await waitFor(() => expect(onError).toHaveBeenCalled());
    await settle();
    expect(reported).toEqual([{ kind: 'download', errorName: 'DownloadError', status: 503 }]);
  });

  it('a stage model that was not drawn', async () => {
    network(200);
    vi.spyOn(ViewerController.prototype, 'getDebugState').mockReturnValue({
      hasInstance: true,
      currentModelId: null,
      hasCurrentModelLoader: false,
      sceneChildrenCount: 0,
      sceneContainsCurrentModelLoader: false,
    });
    const onError = vi.fn();
    await stage(() => true, onError, '/stage/model.obj');
    await waitFor(() => expect(onError).toHaveBeenCalled());
    await settle();
    expect(reported).toEqual([{ kind: 'load', errorName: 'Error', status: undefined }]);
  });

  it('not the context that dispose forces to be lost', async () => {
    network(200);
    const { unmount } = await stage(() => true, vi.fn(), '/stage/model.obj');
    await waitFor(() => expect(canvases.length).toBeGreaterThan(0));
    await settle();
    const canvas = canvases[canvases.length - 1]!;
    const lost = vi.fn();
    canvas.addEventListener('webglcontextlost', lost);
    unmount();
    await settle();
    expect(lost).toHaveBeenCalled();
    expect(reported).toEqual([]);
  });

  it('a browser without WebGL 2 once', async () => {
    await stage(() => false);
    expect(reported).toEqual([{ kind: 'webgl-unavailable', errorName: 'Error', status: undefined }]);
  });
});
