import { createRef } from 'react';
// @vitest-environment jsdom
// #614: without a model the notice stands above the stage and the stage's tools for the model are off. Only the WebGL
// renderer is replaced. Where the notice is drawn is checked in the browser (story LoadError).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Texture } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithI18n } from '../i18n';
import type { ViewerArea } from '../../src/react/areas';
import { ModelViewer, type ModelViewerHandle, type ExploreViewerProps } from '../../src/react/ModelViewer';
import { DownloadError } from '../../src/scene/download';
import { ModelManager } from '../../src/scene/ModelManager';
import { TextureManager } from '../../src/scene/TextureManager';
import type { ViewerModel } from '../../src/scene/ViewerController';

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
const areas: ViewerArea[] = [{ textureId: 'mask', color: '#ff0000', label: 'Hlavice' }];

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

/** The first answers in order, then the model. */
function serve(...statuses: number[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      const status = statuses.shift() ?? 200;
      return new Response(status === 200 ? OBJ : '', { status });
    }),
  );
}

const femur: ViewerModel = { id: 'femur', url: '/api/models/femur/file' };
const viewer = (models: ViewerModel[] = [femur], activeModelId: string | null = 'femur') => (
  <ModelViewer
    models={models}
    activeModelId={activeModelId}
    areas={areas}
    orientation={{ front: '+z', up: '+y' }}
    detectWebGL2={() => true}
  />
);
const show = (models?: ViewerModel[]) => renderWithI18n(viewer(models));
const rendered = () => waitFor(() => expect(document.querySelector('[data-rendered-model]')).not.toBeNull());
const state = (value: string) =>
  waitFor(() => expect(document.querySelector(`[data-viewer-state="${value}"]`)).not.toBeNull());

/** Requests of files whose address has `broken` in it wait for `fail()` and get a 500; the others get the model. */
function failing(broken: string) {
  const waiting: (() => void)[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) =>
      url.includes(broken)
        ? new Promise<Response>((resolve) => waiting.push(() => resolve(new Response('', { status: 500 }))))
        : Promise.resolve(new Response(OBJ, { status: 200 })),
    ),
  );
  return {
    fail: async () => {
      await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
      await act(async () => waiting.splice(0).forEach((done) => done()));
    },
  };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const rail = () => screen.getByTestId('specimen-panel').closest('[data-scene-overlay]')!;
const cube = () => screen.getByRole('group', { name: 'Pohledy na model' });
const stage = () => document.querySelector('[data-tip-bounds]')!;

/** The stage's tools for the model: the comboboxes and "Vzhled", the view cube, the camera panel and its help. */
function expectTools(on: boolean) {
  expect(rail().hasAttribute('inert')).toBe(!on);
  expect(cube().hasAttribute('inert')).toBe(!on);
  expect(button('Zobrazit ovládání modelu').disabled).toBe(!on);
  expect(screen.queryByRole('button', { name: 'Nápověda k ovládání' }) !== null).toBe(on);
  expect(button('Celá obrazovka').disabled).toBe(false);
}

describe('a model that cannot be shown (#614)', () => {
  it.each([
    ['a failed load', 500, 'error'],
    ['a missing file', 404, 'unavailable'],
  ])('%s: the notice comes before the stage, and the tools are off', async (_, status, state) => {
    serve(status);
    await show();
    await waitFor(() => expect(document.querySelector(`[data-viewer-state="${state}"]`)).not.toBeNull());
    expectTools(false);
    const root = document.querySelector<HTMLElement>('[data-fullscreen-root]')!;
    const title = within(root)
      .getAllByText(state === 'error' ? 'Model se nepodařilo zobrazit' : 'Model teď není dostupný')
      .find((element) => !stage().contains(element))!;
    // Read and reached where it is drawn: the notice, then the stage.
    expect(stage().compareDocumentPosition(title) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('the tools come back after a retry that works, and the new scene has the focus', async () => {
    serve(500);
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Zkusit znovu' }));
    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());
    expectTools(true);
    expect(document.activeElement).toBe(screen.getByRole('application'));
  });

  it('a camera panel opened before is closed while there is no model', async () => {
    let fail!: () => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (fail = () => resolve(new Response('', { status: 500 }))))),
    );
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Zobrazit ovládání modelu' }));
    expect(screen.getByTestId('camera-pad')).toBeTruthy();
    await waitFor(() => expect(fail).toBeDefined());
    fail();
    await screen.findByRole('button', { name: 'Zkusit znovu' });
    expect(screen.queryByRole('button', { name: 'Výchozí pohled' })).toBeNull();
    expect(button('Zobrazit ovládání modelu').getAttribute('aria-expanded')).toBe('false');
  });

  it('after cancelled loading the tools are off too', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Zrušit načítání' }));
    await screen.findByRole('button', { name: 'Načíst znovu' });
    expectTools(false);
  });

  it('full screen: entered and left without a model', async () => {
    serve(500);
    await show();
    await screen.findByRole('button', { name: 'Zkusit znovu' });
    await userEvent.click(button('Celá obrazovka'));
    await userEvent.click(await screen.findByRole('button', { name: 'Ukončit celou obrazovku' }));
    expect(document.querySelector('[data-fullscreen]')).toBeNull();
    expect(document.activeElement).toBe(button('Celá obrazovka'));
  });

  it('the tools stay while the model loads', async () => {
    failing('femur');
    await show();
    await screen.findByRole('button', { name: 'Zrušit načítání' });
    expectTools(true);
  });

  it.each([
    ['main texture', { mainTextureUrl: '/broken.png' }],
    ['additional texture', { textures: [{ id: 'mask', url: '/broken.png' }] }],
  ])('a failed %s leaves the model and its tools', async (_, textures) => {
    const net = failing('broken');
    await show([{ ...femur, ...textures }]);
    await net.fail();
    await state('error');
    await rendered();
    expectTools(true);
  });

  it('a second model that fails leaves the tools of the first; chosen, it takes them, and the first brings them back', async () => {
    const tibia: ViewerModel = { id: 'tibia', url: '/api/models/tibia/file', mainTextureUrl: '/broken.png' };
    const net = failing('tibia');
    const { update } = await show([femur]);
    await rendered();
    update(viewer([femur, { ...tibia, mainTextureUrl: null }]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expectTools(true);
    update(viewer([femur, { ...tibia, mainTextureUrl: null }], 'tibia'));
    await net.fail();
    await state('error');
    expectTools(false);
    update(viewer([femur, { ...tibia, mainTextureUrl: null }], 'femur'));
    await waitFor(() => expectTools(true));
  });

  it('a new version of the shown model that fails takes the tools', async () => {
    serve();
    const { update } = await show();
    await rendered();
    serve(500);
    update(viewer([{ ...femur, url: '/api/models/femur/file2', version: 2 }]));
    await state('error');
    expectTools(false);
  });

  it('a model taken out and put back that now fails takes the tools', async () => {
    serve();
    const { update } = await show();
    await rendered();
    update(viewer([]));
    await state('unavailable');
    expectTools(false);
    serve(500);
    update(viewer([femur]));
    await state('error');
    expectTools(false);
  });

  it.each([
    ['the camera toggle', 'Zobrazit ovládání modelu'],
    ['the help', 'Nápověda k ovládání'],
    ['the view cube', 'Zobrazit kostku pohledů'],
    ['the appearance toggle', 'Zobrazit vzhled'],
  ])('the focus on %s goes to "Zkusit znovu" when the load fails', async (_, name) => {
    const net = failing('femur');
    await show();
    const tool = await screen.findByRole('button', { name: name });
    act(() => tool.focus());
    expect(document.activeElement).toBe(tool);
    await net.fail();
    await waitFor(() => expect(document.activeElement).toBe(button('Zkusit znovu')));
  });

  it('without a retry the focus goes to the scene', async () => {
    let gone: (() => void) | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (gone = () => resolve(new Response('', { status: 404 }))))),
    );
    await show();
    act(() => button('Zobrazit ovládání modelu').focus());
    await waitFor(() => expect(gone).toBeDefined());
    await act(async () => gone!());
    await state('unavailable');
    expect(document.activeElement).toBe(screen.getByRole('application'));
  });

  it.each([['Celá obrazovka'], [null]])('the focus is not moved when it is on %s or outside', async (name) => {
    const net = failing('femur');
    await show();
    act(() => button('Zobrazit ovládání modelu').focus());
    const target = name ? button(name) : null;
    act(() => (target ? target.focus() : (document.activeElement as HTMLElement).blur()));
    await net.fail();
    await screen.findByRole('button', { name: 'Zkusit znovu' });
    expect(document.activeElement).toBe(target ?? document.body);
  });

  it('a switch of the tab or window does not forget where the focus is', async () => {
    const net = failing('femur');
    await show();
    const tool = button('Zobrazit ovládání modelu');
    act(() => tool.focus());
    // What a browser sends then: a blur of the element that stays the active one.
    fireEvent.focusOut(tool);
    await net.fail();
    await waitFor(() => expect(document.activeElement).toBe(button('Zkusit znovu')));
  });
});

/** Every file waits until it is aborted; returns the addresses asked for. */
function hanging() {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, { signal }: RequestInit = {}) => {
      asked.push(url);
      return new Promise<Response>((_, reject) =>
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
      );
    }),
  );
  return asked;
}

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
const cancelLoad = async () => {
  await userEvent.click(await screen.findByRole('button', { name: 'Zrušit načítání' }));
  await settle();
};
const textured: ViewerModel = { ...femur, textures: [{ id: 'mask', url: '/mask.png' }] };
const picked = (models: ViewerModel[], props: Partial<ExploreViewerProps> = {}) => (
  <ModelViewer
    models={models}
    activeModelId="femur"
    areas={areas}
    orientation={{ front: '+z', up: '+y' }}
    detectWebGL2={() => true}
    {...props}
  />
);

describe('cancelled loading stays cancelled', () => {
  it.each([
    ['a plain model', femur, {}],
    ['a shown areas texture (a quiz)', textured, { activeTextureId: 'mask', highlightOn: 'shown' as const }],
    ['a selected area (the quiz editor)', textured, { highlightedArea: areas[0]! }],
  ])('%s: nothing is asked for again, also with a new list of the same models', async (_, model, props) => {
    const asked = hanging();
    const { update } = await renderWithI18n(picked([model], props));
    await cancelLoad();
    const before = asked.length;
    update(picked([{ ...model }], props));
    await settle();
    expect(asked.length).toBe(before);
    expect(button('Načíst znovu')).toBeTruthy();
    await state('cancelled');
  });

  it('a texture or an area chosen afterwards does not load either', async () => {
    const asked = hanging();
    const { update } = await renderWithI18n(picked([textured]));
    await cancelLoad();
    const before = asked.length;
    update(picked([textured], { activeTextureId: 'mask' }));
    update(picked([textured], { highlightedArea: areas[0]! }));
    await settle();
    expect(asked.length).toBe(before);
    await state('cancelled');
  });

  it('another model added to the list keeps the cancelled notice', async () => {
    hanging();
    const { update } = await renderWithI18n(picked([femur]));
    await cancelLoad();
    update(picked([femur, { id: 'tibia', url: '/api/models/tibia/file', mainTextureUrl: '/tibia.png' }]));
    await settle();
    expect(button('Načíst znovu')).toBeTruthy();
    await state('cancelled');
  });

  it('"Načíst znovu" loads the model', async () => {
    hanging();
    await show();
    await cancelLoad();
    serve();
    await userEvent.click(button('Načíst znovu'));
    await rendered();
  });

  it.each([
    ['another version', [{ ...femur, version: 2 }], 'femur'],
    ['another model', [femur, { id: 'tibia', url: '/api/models/tibia/file' }], 'tibia'],
  ])('%s loads', async (_, models, active) => {
    hanging();
    const { update } = await show();
    await cancelLoad();
    serve();
    update(viewer(models, active));
    await waitFor(() => expect(document.querySelector(`[data-rendered-model="${active}"]`)).not.toBeNull());
    await state('idle');
  });

  it('back from another model, the cancelled one loads', async () => {
    const tibia: ViewerModel = { id: 'tibia', url: '/api/models/tibia/file' };
    hanging();
    const { update } = await show([femur, tibia]);
    await cancelLoad();
    serve();
    update(viewer([femur, tibia], 'tibia'));
    await state('idle');
    update(viewer([femur, tibia], 'femur'));
    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());
  });

  it('cancelled by a click, then another model is asked for: the reset lasts', async () => {
    textureFiles();
    vi.mocked(TextureManager.prototype.loadTextureWithAuth).mockImplementation(
      (_url, _auth, onProgress, signal) =>
        new Promise((_, reject) => {
          onProgress?.(10, 'downloading-texture');
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    serve();
    const both = (active: string, mainTextureUrl?: string) => (
      <ModelViewer
        models={[
          { ...femur, ...(mainTextureUrl ? { mainTextureUrl } : {}) },
          { id: 'tibia', url: '/api/models/tibia/file' },
        ]}
        activeModelId={active}
        areas={areas}
        orientation={{ front: '+z', up: '+y' }}
        detectWebGL2={() => true}
      />
    );
    const { update } = await renderWithI18n(both('femur'));
    await drawnModel();
    update(both('femur', '/slow.png'));
    const cancel = await screen.findByRole('button', { name: 'Zrušit načítání' });
    // As in a browser: what the abort brings about runs inside the click, so React counts it as part of it.
    const clicking = vi.spyOn(window, 'event', 'get').mockReturnValue(new MouseEvent('click'));
    await userEvent.click(cancel);
    await settle();
    clicking.mockRestore();
    await state('cancelled');
    update(both('tibia', '/slow.png'));
    await settle();
    expect(screen.queryByRole('button', { name: 'Načíst znovu' })).toBeNull();
    expect(document.querySelector('[data-viewer-state="cancelled"]')).toBeNull();
  });
});

describe('the message of a failure', () => {
  const tibia: ViewerModel = { id: 'tibia', url: '/api/models/tibia/file' };
  const alertTitles = () => screen.queryAllByRole('alert').map((alert) => alert.textContent);

  it.each([
    ['a failed load', 500],
    ['a missing file', 404],
  ])('%s: it goes when the model is drawn after all, and a new failure shows it again', async (_, status) => {
    serve();
    const { update } = await show([femur, tibia]);
    await rendered();
    serve(status);
    update(viewer([femur, tibia], 'tibia'));
    await state(status === 404 ? 'unavailable' : 'error');
    serve();
    update(viewer([femur, tibia], 'femur'));
    await state('idle');
    update(viewer([femur, tibia], 'tibia'));
    await waitFor(() => expect(document.querySelector('[data-rendered-model="tibia"]')).not.toBeNull());
    await state('idle');
    expect(alertTitles()).toEqual([]);
    expect(screen.queryByText('Model teď není dostupný')).toBeNull();
    expectTools(true);
    serve(500);
    update(viewer([femur, { ...tibia, version: 2 }], 'tibia'));
    await state('error');
    expect(screen.getByRole('alert').textContent).toContain('Model se nepodařilo zobrazit');
  });

  it.each([
    ['main texture', { mainTextureUrl: '/broken.png' }],
    ['additional texture', { textures: [{ id: 'mask', url: '/broken.png' }] }],
  ])('a failed %s: says that the model is shown without it', async (_, textures) => {
    const net = failing('broken');
    await show([{ ...femur, ...textures }]);
    await net.fail();
    await rendered();
    await state('error');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('Texturu se nepodařilo načíst');
    expect(screen.getByRole('alert').textContent).toContain('ne všechny jeho textury se načetly');
    expect(screen.queryByText('Model se nepodařilo zobrazit')).toBeNull();
    expect(button('Zkusit znovu')).toBeTruthy();
  });

  it('a failed texture and model file: the model is what failed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 500 })),
    );
    await show([{ ...femur, mainTextureUrl: '/broken.png' }]);
    await state('error');
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('Model se nepodařilo zobrazit');
    expect(screen.queryByText('Texturu se nepodařilo načíst')).toBeNull();
  });
});

/** Every request waits for `answer(status)`; an aborted one rejects. */
function held() {
  const asked: { url: string; signal: AbortSignal; answer: (status?: number) => Promise<void> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (url: string, { signal }: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          asked.push({
            url,
            signal: signal!,
            answer: (status = 200) => act(async () => resolve(new Response(status === 200 ? OBJ : '', { status }))),
          });
        }),
    ),
  );
  const next = async (index: number) => {
    await waitFor(() => expect(asked.length).toBeGreaterThan(index));
    return asked[index]!;
  };
  return { asked, next };
}

const drawnModel = () => waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());

describe('a texture and a cancelled model', () => {
  it('a changed main texture downloads nothing', async () => {
    const asked = hanging();
    const { update } = await show();
    await cancelLoad();
    update(viewer([{ ...femur, mainTextureUrl: '/new.png' }]));
    await settle();
    expect(asked).toEqual([femur.url]);
    await state('cancelled');
    expect(screen.queryByRole('button', { name: 'Zrušit načítání' })).toBeNull();
  });

  /** Cancel pressed while the file is being processed; `done` lets the processing end. */
  async function cancelDuringProcessing(broken = false) {
    let done!: () => void;
    const gate = new Promise<void>((resolve) => (done = resolve));
    const manager = ModelManager.prototype as unknown as { loadObjModel: (...args: unknown[]) => Promise<unknown> };
    const original = manager.loadObjModel;
    const spy = vi.spyOn(manager, 'loadObjModel').mockImplementation(async function (this: unknown, ...args) {
      await gate;
      if (broken) throw new Error('broken file');
      return original.apply(this, args);
    });
    serve();
    const view = await show();
    await waitFor(() => expect(spy).toHaveBeenCalled());
    await userEvent.click(button('Zrušit načítání'));
    act(() => button('Načíst znovu').focus());
    await act(async () => done());
    return { spy, ...view };
  }

  it('cancelled while the file is processed: the model is drawn and usable', async () => {
    const { spy, update } = await cancelDuringProcessing();
    await drawnModel();
    await state('idle');
    expect(screen.queryByRole('button', { name: 'Načíst znovu' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('application'));
    spy.mockRestore();
    // Drawn like any other model: shown again without a new download.
    const tibia: ViewerModel = { id: 'tibia', url: '/api/models/tibia/file' };
    update(viewer([femur, tibia], 'tibia'));
    await waitFor(() => expect(document.querySelector('[data-rendered-model="tibia"]')).not.toBeNull());
    update(viewer([femur, tibia], 'femur'));
    await drawnModel();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === femur.url)).toHaveLength(1);
  });

  it('cancelled while a broken file is processed: the error alone', async () => {
    const { spy } = await cancelDuringProcessing(true);
    await state('error');
    expect(screen.queryByRole('button', { name: 'Načíst znovu' })).toBeNull();
    expect(document.activeElement).toBe(button('Zkusit znovu'));
    spy.mockRestore();
  });

  it('a load cancelled for another model leaves no notice after switching back', async () => {
    const net = held();
    const { update } = await show();
    await (await net.next(0)).answer();
    await drawnModel();
    const tibia: ViewerModel = { id: 'tibia', url: '/tibia', mainTextureUrl: '/tibia.png' };
    update(viewer([femur, tibia], 'tibia'));
    await cancelLoad();
    update(viewer([femur, tibia]));
    await state('idle');
    expect(screen.queryByRole('button', { name: 'Načíst znovu' })).toBeNull();
  });
});

/** Image files cannot be decoded in jsdom: an address with `broken` fails, one with `gone` answers that status. */
function textureFiles() {
  vi.spyOn(TextureManager.prototype, 'loadTextureWithAuth').mockImplementation(async (url) => {
    const gone = /gone-(\d+)/.exec(url)?.[1];
    if (gone) throw new DownloadError(url, Number(gone), '');
    if (url.includes('broken')) throw new Error('broken');
    return new Texture();
  });
}

describe('textures downloaded side by side', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(['loaded', 'broken'])('one %s, the other unanswered: the download can still be cancelled', async (other) => {
    serve();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(TextureManager.prototype, 'loadTextureWithAuth').mockImplementation(
      async (url, _auth, onProgress, signal) => {
        onProgress?.(0, 'preparing');
        if (url === '/hanging.png') {
          await new Promise<never>((_, reject) =>
            signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
          );
        }
        if (url === '/broken.png') throw new Error('broken');
        return new Texture();
      },
    );
    await show([{ ...femur, mainTextureUrl: '/hanging.png', textures: [{ id: 'mask', url: `/${other}.png` }] }]);
    await settle();
    expect(button('Zrušit načítání')).toBeTruthy();
  });

  it.each([
    // A file with no answer yet: "Připravuje se stahování".
    ['the file', '/model.obj', /připravuje|model/i],
    ['a texture', '/hanging.png', /textur/i],
  ])('the progress names %s while only that is missing', async (_, missing, said) => {
    const never = (signal: AbortSignal) =>
      new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
      );
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, { signal }: RequestInit) =>
        url === missing ? never(signal!) : Promise.resolve(new Response(OBJ)),
      ),
    );
    let answered = false;
    vi.spyOn(TextureManager.prototype, 'loadTextureWithAuth').mockImplementation(
      async (url, _auth, onProgress, signal) => {
        onProgress?.(0, 'preparing');
        // Its answer comes after the file has been asked for.
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (url === missing) await never(signal!);
        onProgress?.(100, 'texture-loaded');
        answered = true;
        return new Texture();
      },
    );
    const texture = missing === '/model.obj' ? '/ok.png' : missing;
    await show([{ ...femur, url: '/model.obj', mainTextureUrl: texture }]);
    if (texture === '/ok.png') await waitFor(() => expect(answered).toBe(true));
    await settle();
    const bar = screen.getByRole('progressbar');
    expect(bar.closest('div')!.textContent).toMatch(said);
    // How much of the textures is still to come is not known: no value that would stand still.
    if (texture !== '/ok.png') expect(bar.hasAttribute('value')).toBe(false);
  });

  it.each([500, 404])(
    'the file answering %s ends the textures still on the way; "Zkusit znovu" loads all',
    async (status) => {
      serve(status);
      const signals: AbortSignal[] = [];
      vi.spyOn(TextureManager.prototype, 'loadTextureWithAuth').mockImplementation(
        async (_url, _auth, onProgress, signal) => {
          onProgress?.(0, 'preparing');
          signals.push(signal!);
          if (signals.length === 1) {
            await new Promise<never>((_, reject) =>
              signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
            );
          }
          return new Texture();
        },
      );
      await show([{ ...femur, mainTextureUrl: '/picture.png' }]);
      await settle();

      expect(signals.map((s) => s.aborted)).toEqual([true]);
      expect(screen.queryByRole('progressbar')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Zrušit načítání' })).toBeNull();
      expect(document.querySelector('[aria-busy="true"]')).toBeNull();
      // One message, with the button that fits it: none for a model that is gone.
      expect(screen.queryByRole('button', { name: 'Načíst znovu' })).toBeNull();
      expect(screen.queryAllByRole('button', { name: 'Zkusit znovu' })).toHaveLength(status === 404 ? 0 : 1);
      if (status === 404) return;

      await userEvent.click(button('Zkusit znovu'));
      await drawnModel();
      expect(signals).toHaveLength(2);
    },
  );
});

describe('the stage while another model is opened', () => {
  const tibia: ViewerModel = { id: 'tibia', url: '/api/models/tibia/file', mainTextureUrl: '/tibia.png' };
  const both = (active: string) => (
    <ModelViewer
      models={[femur, tibia]}
      activeModelId={active}
      areas={areas}
      correctArea={{ textureId: 'mask', color: '#ff0000' }}
      detectWebGL2={() => true}
    />
  );
  const drawnId = () => document.querySelector('[data-viewer-state]')!.getAttribute('data-rendered-model');

  /** `tibia`'s texture gets no answer until the next one asked for. */
  function unanswered() {
    let hanging = true;
    vi.spyOn(TextureManager.prototype, 'loadTextureWithAuth').mockImplementation(async (_url, _a, _p, signal) => {
      if (hanging) {
        await new Promise<never>((_, reject) =>
          signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
        );
      }
      return new Texture();
    });
    return () => (hanging = false);
  }
  afterEach(() => vi.restoreAllMocks());

  it('says of no model that it is drawn: while loading, after "Zrušit", and takes the new one', async () => {
    serve();
    const answer = unanswered();
    const { update } = await renderWithI18n(both('femur'));
    await drawnModel();

    update(both('tibia'));
    await settle();
    expect(drawnId()).toBeNull();
    await state('loading');
    await cancelLoad();
    expect(drawnId()).toBeNull();
    await state('cancelled');

    answer();
    await userEvent.click(button('Načíst znovu'));
    await waitFor(() => expect(drawnId()).toBe('tibia'));
  });

  it('draws the first one again after going back', async () => {
    serve();
    unanswered();
    const { update } = await renderWithI18n(both('femur'));
    await drawnModel();

    update(both('tibia'));
    await settle();
    update(both('femur'));

    await waitFor(() => expect(drawnId()).toBe('femur'));
    await state('idle');
  });
});

describe('a failed texture', () => {
  beforeEach(textureFiles);
  afterEach(() => vi.restoreAllMocks());
  const mask = (url: string): ViewerModel => ({ ...femur, textures: [{ id: 'mask', url }] });

  it.each([404, 410])('answering %s: the model stays, the message is about the texture', async (status) => {
    serve();
    const onUnavailable = vi.fn();
    const onError = vi.fn();
    await renderWithI18n(picked([{ ...femur, mainTextureUrl: `/gone-${status}.png` }], { onUnavailable, onError }));
    await drawnModel();
    await state('error');
    expect(screen.getByRole('alert').textContent).toContain('Texturu se nepodařilo načíst');
    expect(screen.queryByText('Model teď není dostupný')).toBeNull();
    expect(onUnavailable).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.any(DownloadError));
  });

  it('says nothing before the model is drawn', async () => {
    const net = held();
    await show([{ ...femur, mainTextureUrl: '/broken.png' }]);
    await net.next(0);
    expect(screen.queryByRole('alert')).toBeNull();
    await state('loading');
  });

  it.each([
    ['replaced', [mask('/other.png')]],
    ['removed', [femur]],
  ])('%s: the message goes', async (_, models) => {
    serve();
    const { update } = await show([mask('/broken.png')]);
    await state('error');
    update(viewer(models));
    await state('idle');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('loaded after all: the message goes', async () => {
    serve();
    let fails = true;
    vi.mocked(TextureManager.prototype.loadTextureWithAuth).mockImplementation(async () => {
      if (fails) throw new Error('offline');
      return new Texture();
    });
    const { update } = await show([mask('/mask.png')]);
    await state('error');
    fails = false;
    update(viewer([femur]));
    await state('idle');
    update(viewer([mask('/mask.png')]));
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a file that failed', () => {
  const tibia: ViewerModel = { id: 'tibia', url: '/api/models/tibia/file' };
  const both = (active: string, props: Partial<ExploreViewerProps> = {}) => (
    <ModelViewer
      models={[femur, tibia]}
      activeModelId={active}
      areas={areas}
      orientation={{ front: '+z', up: '+y' }}
      detectWebGL2={() => true}
      {...props}
    />
  );
  /** The requests of the model file of `femur`, without its textures. */
  const files = (asked: readonly { url: string }[]) => asked.filter(({ url }) => url === femur.url).length;

  it.each([
    ['a shown texture (a quiz)', { activeTextureId: 'mask', highlightOn: 'shown' as const }],
    ['a selected area', { highlightedArea: areas[0]! }],
  ])('%s does not ask for it again', async (_, props) => {
    textureFiles();
    const net = held();
    await renderWithI18n(picked([textured], props));
    await (await net.next(0)).answer(500);
    await state('error');
    await settle();
    expect(files(net.asked)).toBe(1);
    expect(screen.queryByRole('button', { name: 'Zrušit načítání' })).toBeNull();
  });

  it('a texture or an area chosen afterwards does not ask for it either, and "Zkusit znovu" shows them', async () => {
    textureFiles();
    const shown = vi.spyOn(TextureManager.prototype, 'switchOtherTexture');
    const marked = vi.spyOn(TextureManager.prototype, 'applyMaskToMainTexture');
    const net = held();
    const { update } = await renderWithI18n(picked([textured]));
    await (await net.next(0)).answer(500);
    await state('error');
    update(picked([textured], { activeTextureId: 'mask' }));
    update(picked([textured], { activeTextureId: 'mask', highlightedArea: areas[0]! }));
    await settle();
    expect(files(net.asked)).toBe(1);
    await userEvent.click(button('Zkusit znovu'));
    await (await net.next(1)).answer();
    await drawnModel();
    await waitFor(() => expect(marked).toHaveBeenCalled());
    expect(shown).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('the first load shows the chosen texture, as a quiz asks for it', async () => {
    textureFiles();
    const shown = vi.spyOn(TextureManager.prototype, 'switchOtherTexture');
    serve();
    await renderWithI18n(picked([textured], { activeTextureId: 'mask', highlightOn: 'shown' }));
    await drawnModel();
    await waitFor(() => expect(shown).toHaveBeenCalledWith('mask', expect.anything()));
    vi.restoreAllMocks();
  });

  it.each([
    ['failed', 500],
    ['was gone', 404],
  ])('a file that %s is loading again: progress, no old message', async (_, status) => {
    const net = held();
    const { update } = await renderWithI18n(both('femur'));
    await (await net.next(0)).answer(status);
    await state(status === 404 ? 'unavailable' : 'error');
    update(both('tibia'));
    await (await net.next(1)).answer();
    await state('idle');
    update(both('femur'));
    await net.next(2);
    await state('loading');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Model teď není dostupný')).toBeNull();
    expect(screen.getByRole('button', { name: 'Zrušit načítání' })).toBeTruthy();
    await (await net.next(2)).answer(500);
    await state('error');
    expect(screen.getByRole('alert').textContent).toContain('Model se nepodařilo zobrazit');
  });

  it.each([500, 404])(
    'asked for again while loading, then answering %s: the drawn model has no message',
    async (status) => {
      const net = held();
      const { update } = await renderWithI18n(both('femur'));
      await net.next(0);
      update(both('tibia'));
      update(both('femur'));
      // The left request is over: its answer comes too late.
      expect((await net.next(0)).signal.aborted).toBe(true);
      await (await net.next(0)).answer(status);
      await (await net.next(1)).answer();
      await drawnModel();
      await state('idle');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText('Model teď není dostupný')).toBeNull();
    },
  );

  it('the focus on "Zkusit znovu" goes to the scene when a new version loads', async () => {
    const net = held();
    const { update } = await show();
    await (await net.next(0)).answer(500);
    act(() => button('Zkusit znovu').focus());
    update(viewer([{ ...femur, version: 2 }]));
    await net.next(1);
    expect(screen.queryByRole('button', { name: 'Zkusit znovu' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('application'));
  });

  it('a focused button that went away earlier does not pull the focus back from the page', async () => {
    const net = held();
    const outside = document.body.appendChild(document.createElement('button'));
    const { update } = await show();
    const cancel = await screen.findByRole('button', { name: 'Zrušit načítání' });
    act(() => cancel.focus());
    await (await net.next(0)).answer();
    await drawnModel();
    act(() => outside.focus());
    update(viewer([{ ...femur, version: 2 }]));
    await (await net.next(1)).answer(500);
    await state('error');
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});

describe('a new download after a cancel', () => {
  it('for the drawn model: the notice goes, progress and cancel come back', async () => {
    textureFiles();
    let arrive!: (texture: Texture) => void;
    vi.mocked(TextureManager.prototype.loadTextureWithAuth).mockImplementation(
      (url, _auth, onProgress, signal) =>
        new Promise((resolve, reject) => {
          onProgress?.(10, 'downloading-texture');
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          if (url === '/second.png') arrive = resolve;
        }),
    );
    serve();
    const { update } = await show();
    await drawnModel();
    update(viewer([{ ...femur, mainTextureUrl: '/first.png' }]));
    await cancelLoad();
    await state('cancelled');
    update(viewer([{ ...femur, mainTextureUrl: '/second.png' }]));
    await screen.findByRole('button', { name: 'Zrušit načítání' });
    expect(screen.queryByRole('button', { name: 'Načíst znovu' })).toBeNull();
    await act(async () => arrive(new Texture()));
    await state('idle');
    vi.restoreAllMocks();
  });
});

describe('a texture replaced on a drawn model', () => {
  afterEach(() => vi.restoreAllMocks());

  /** The first texture arrives, the next ones wait for `arrive()`. */
  function slowTextures() {
    const first = new Texture();
    const freed = vi.spyOn(first, 'dispose');
    let arrive!: () => void;
    vi.spyOn(TextureManager.prototype, 'loadTextureWithAuth').mockImplementation(
      (url, _auth, onProgress, signal) =>
        new Promise((resolve, reject) => {
          onProgress?.(10, 'downloading-texture');
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          if (url === '/first.png') resolve(first);
          else arrive = () => resolve(new Texture());
        }),
    );
    return {
      freed,
      arrive: async () => {
        await waitFor(() => expect(arrive).toBeDefined());
        await act(async () => arrive());
      },
    };
  }
  const main = (url: string) => ({ ...femur, mainTextureUrl: url });

  it('the old picture stays until the new one is there', async () => {
    const textures = slowTextures();
    serve();
    const { update } = await show([main('/first.png')]);
    await drawnModel();
    update(viewer([main('/second.png')]));
    await screen.findByRole('button', { name: 'Zrušit načítání' });
    expect(textures.freed).not.toHaveBeenCalled();
    await textures.arrive();
    await waitFor(() => expect(textures.freed).toHaveBeenCalled());
  });

  it('cancelled: the old picture goes, and the viewer says so (#805)', async () => {
    const textures = slowTextures();
    serve();
    const { update } = await show([main('/first.png')]);
    await drawnModel();
    update(viewer([main('/second.png')]));
    await cancelLoad();
    await state('cancelled');
    await waitFor(() => expect(textures.freed).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Načíst znovu' })).toBeTruthy();
  });

  it.each(['fails', 'is cancelled'])(
    '#808 the main texture %s under a highlight, another one chosen: no note says it is drawn on the main one',
    async (how) => {
      const other = { id: 'other', url: '/other.png' };
      const model = { ...main('/first.png'), textures: [{ id: 'mask', url: '/mask.png' }, other] };
      vi.spyOn(TextureManager.prototype, 'loadTextureWithAuth').mockImplementation(
        (url, _auth, onProgress, signal) =>
          new Promise((resolve, reject) => {
            onProgress?.(10, 'downloading-texture');
            signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
            if (url !== '/first.png') resolve(new Texture());
            else if (how === 'fails') reject(new Error('500'));
          }),
      );
      serve();
      await renderWithI18n(
        picked([model], {
          highlightedArea: areas[0]!,
          activeTextureId: 'other',
          textures: [
            { id: null, label: 'Povrch' },
            { id: 'other', label: 'Řez' },
          ],
          onTextureChange: () => undefined,
        }),
      );
      if (how !== 'fails') await cancelLoad();

      await waitFor(() => expect(document.body.textContent).toContain('není zvýrazněná'));
      await settle();
      expect(document.body.textContent).not.toContain('Výběr je vidět na hlavní textuře');
    },
  );

  const question = (id: string) => ({
    ...femur,
    mainTextureUrl: `/${id}.png`,
    textures: [{ id, url: `/${id}.png` }],
  });
  const asked = (id: string) =>
    picked([question(id)], {
      // The quiz mode, as a host passes it.
      ...({ mode: 'quiz' } as object),
      activeTextureId: id,
      areas: [{ textureId: id, color: '#ff0000', letter: 'B' }],
      correctArea: { textureId: id, color: '#ff0000' },
      highlightedArea: { textureId: id, color: '#ff0000', letter: 'B' },
    });

  it('another question of a quiz never shows the previous one', async () => {
    vi.spyOn(TextureManager.prototype, 'loadTextureWithAuth').mockImplementation(
      (url, _auth, onProgress, signal) =>
        new Promise((resolve, reject) => {
          onProgress?.(10, 'downloading-texture');
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          if (url === '/first.png') resolve(new Texture());
        }),
    );
    serve();
    const { update } = await renderWithI18n(asked('first'));
    await drawnModel();
    expect(screen.getByTestId('correct-area').textContent).toContain('obtažená');
    expect(screen.getByTestId('selection-legend')).toBeTruthy();
    const before = screen.getByRole('application');
    update(asked('second'));
    await cancelLoad();
    await state('cancelled');
    expect(screen.getByRole('application')).not.toBe(before);
    expect(document.querySelector('[data-rendered-model]')).toBeNull();
    expect(button('Načíst znovu')).toBeTruthy();
    // No claim about a model that is not drawn.
    expect(screen.getByTestId('correct-area').textContent).toBe('Správná oblast: B');
    expect(screen.queryByTestId('selection-legend')).toBeNull();
  });

  it('a main texture replaced while another texture is shown is freed', async () => {
    const textures = slowTextures();
    serve();
    const shown = (url: string) =>
      picked([{ ...main(url), textures: [{ id: 'mask', url: '/first.png?mask' }] }], { activeTextureId: 'mask' });
    const { update } = await renderWithI18n(shown('/first.png'));
    await textures.arrive();
    await drawnModel();
    update(shown('/second.png'));
    await textures.arrive();
    await waitFor(() => expect(textures.freed).toHaveBeenCalled());
  });

  it('a later download does not leave the old picture without a message', async () => {
    const textures = slowTextures();
    serve();
    const { update } = await show([main('/first.png')]);
    await drawnModel();
    update(viewer([main('/second.png')]));
    await cancelLoad();
    await state('cancelled');
    update(viewer([{ ...main('/second.png'), textures: [{ id: 'mask', url: '/mask.png' }] }]));
    await screen.findByRole('button', { name: 'Zrušit načítání' });
    await textures.arrive();
    await state('cancelled');
    expect(button('Načíst znovu')).toBeTruthy();
  });

  it('back to an earlier texture and cancelled: a later download does not take the notice away', async () => {
    textureFiles();
    const waiting: (() => void)[] = [];
    vi.mocked(TextureManager.prototype.loadTextureWithAuth).mockImplementation(
      (_url, _auth, onProgress, signal) =>
        new Promise((resolve, reject) => {
          onProgress?.(10, 'downloading-texture');
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          waiting.push(() => resolve(new Texture()));
        }),
    );
    const arrive = async () => {
      await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
      await act(async () => waiting.shift()!());
    };
    serve();
    const { update } = await show([main('/first.png')]);
    await arrive();
    await drawnModel();
    update(viewer([main('/second.png')]));
    await arrive();
    await state('idle');
    update(viewer([main('/first.png')]));
    await cancelLoad();
    await state('cancelled');
    waiting.length = 0;
    update(viewer([{ ...main('/first.png'), textures: [{ id: 'mask', url: '/mask.png' }] }]));
    await screen.findByRole('button', { name: 'Zrušit načítání' });
    await arrive();
    await state('cancelled');
  });
});

describe('what a retry and late answers leave behind (#617)', () => {
  beforeEach(textureFiles);
  afterEach(() => vi.restoreAllMocks());
  const tibia: ViewerModel = { id: 'tibia', url: '/api/models/tibia/file' };
  const both = (active: string) => (
    <ModelViewer models={[femur, tibia]} activeModelId={active} areas={areas} detectWebGL2={() => true} />
  );
  const marked = () =>
    vi.spyOn(TextureManager.prototype, 'applyMaskToMainTexture').mockImplementation(() => Promise.resolve(null));

  it.each([500, 404])('a first request answering %s while the model is asked for again: no error', async (status) => {
    const net = held();
    const { update } = await renderWithI18n(both('femur'));
    await net.next(0);
    update(both('tibia'));
    update(both('femur'));
    await (await net.next(0)).answer(status);
    await net.next(1);
    await state('loading');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Model teď není dostupný')).toBeNull();
    await (await net.next(1)).answer(500);
    await state('error');
  });

  it('an area chosen while the model could not be shown is highlighted after "Zkusit znovu"', async () => {
    const applied = marked();
    serve(500);
    const ref = createRef<ModelViewerHandle>();
    await renderWithI18n(picked([{ ...textured, mainTextureUrl: '/main.png' }], { ref }));
    await state('error');
    act(() => void ref.current!.highlightArea('femur', 'mask', '#ff0000'));
    await userEvent.click(button('Zkusit znovu'));
    await drawnModel();
    await waitFor(() =>
      expect(applied).toHaveBeenCalledWith(
        expect.anything(),
        'mask',
        '#ff0000',
        expect.anything(),
        0.5,
        null,
        'main',
        expect.anything(),
        expect.anything(),
      ),
    );
    expect(screen.getAllByText('Vybraná oblast: Hlavice').length).toBeGreaterThan(0);
  });

  it.each([
    ['the main texture', { mainTextureUrl: '/broken.png' }],
    ['the areas texture', { textures: [{ id: 'mask', url: '/broken.png' }] }],
  ])('%s is missing: a chosen area is said not to be highlighted', async (_, part) => {
    marked();
    serve();
    await renderWithI18n(
      picked([{ ...textured, mainTextureUrl: '/main.png', ...part }], { highlightedArea: areas[0]! }),
    );
    await drawnModel();
    await screen.findByText(/Vybraná oblast: Hlavice.*není zvýrazněná/);
  });

  it('all textures there: nothing is said about the highlight', async () => {
    marked();
    serve();
    await renderWithI18n(picked([{ ...textured, mainTextureUrl: '/main.png' }], { highlightedArea: areas[0]! }));
    await drawnModel();
    await state('idle');
    expect(screen.queryByText(/není zvýrazněná/)).toBeNull();
  });

  it('a cancelled areas texture keeps its notice when another texture is replaced', async () => {
    const arrive: (() => void)[] = [];
    vi.mocked(TextureManager.prototype.loadTextureWithAuth).mockImplementation(
      (_url, _auth, onProgress, signal) =>
        new Promise((resolve, reject) => {
          onProgress?.(10, 'downloading-texture');
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          arrive.push(() => resolve(new Texture()));
        }),
    );
    serve();
    const withTextures = (...urls: string[]) =>
      viewer([{ ...femur, textures: urls.map((url, i) => ({ id: `t${i}`, url })) }]);
    const { update } = await show();
    await drawnModel();
    update(withTextures('/a.png'));
    await cancelLoad();
    await state('cancelled');
    arrive.length = 0;
    update(withTextures('/a.png', '/b.png'));
    await screen.findByRole('button', { name: 'Zrušit načítání' });
    await act(async () => arrive.shift()!());
    await state('cancelled');
    expect(button('Načíst znovu')).toBeTruthy();
  });
});
