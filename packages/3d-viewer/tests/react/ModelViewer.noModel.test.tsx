// @vitest-environment jsdom
// #614: without a model the notice stands above the stage and the stage's tools for the model are off. Only the WebGL
// renderer is replaced. Where the notice is drawn is checked in the browser (story LoadError).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithI18n } from '../i18n';
import type { ViewerArea } from '../../src/react/areas';
import { ModelViewer } from '../../src/react/ModelViewer';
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
const viewer = (models: ViewerModel[] = [femur], activeModelId = 'femur') => (
  <ModelViewer models={models} activeModelId={activeModelId} areas={areas} detectWebGL2={() => true} />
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
const rail = () => screen.getByTestId('scene-pickers').closest('[data-scene-overlay]')!;
const cube = () => screen.getByRole('group', { name: 'Pohledy z os X, Y a Z' });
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
