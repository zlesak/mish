// @vitest-environment jsdom
// #720: a lost graphics context is said, with a way to draw the model again. Only the WebGL renderer is replaced; the
// real context loss is checked in the browser (story LostContext).
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chosenOption } from '../areas';
import { renderWithI18n } from '../i18n';
import type { ViewerArea } from '../../src/react/areas';
import { ModelViewer, type ExploreViewerProps } from '../../src/react/ModelViewer';
import { ViewerController } from '../../src/scene/ViewerController';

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
        // The real one loses the context, which fires the event on the canvas.
        forceContextLoss: vi.fn(() => canvas.dispatchEvent(new Event('webglcontextlost'))),
      }),
    },
  };
});

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
const areas: ViewerArea[] = [{ textureId: 'mask', color: '#ff0000', label: 'Hlavice' }];
const TITLE = '3D model se přestal zobrazovat';

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(OBJ, { status: 200 })),
  );
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

const viewer = (props: Partial<ExploreViewerProps> = {}) => (
  <ModelViewer
    models={[{ id: 'femur', url: '/api/models/femur/file' }]}
    activeModelId="femur"
    areas={areas}
    detectWebGL2={() => true}
    {...props}
  />
);
const rendered = () => waitFor(() => expect(document.querySelector('[data-rendered-model]')).not.toBeNull());
const canvas = () => document.querySelector('canvas')!;
const fire = (type: string) => act(() => void canvas().dispatchEvent(new Event(type)));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const inert = () => canvas().closest('[inert]') !== null;

async function lose(props: Partial<ExploreViewerProps> = {}) {
  const view = await renderWithI18n(viewer(props));
  await rendered();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  fire('webglcontextlost');
  await wait(1_100);
  return view;
}

describe('a lost graphics context (#720)', () => {
  it('is said after a moment, and the tools are off', async () => {
    await renderWithI18n(viewer());
    await rendered();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fire('webglcontextlost');
    await wait(500);
    expect(screen.queryByText(TITLE)).toBeNull();
    await wait(600);
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(button('Zkusit znovu')).toBeTruthy();
    expect(button('Zobrazit ovládání modelu').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Nápověda k ovládání' })).toBeNull();
    expect(inert()).toBe(true);
    expect(document.querySelector('[data-viewer-state="lost"]')).not.toBeNull();
  });

  it.each([
    ['the scene', () => screen.getByRole('application')],
    ['a tool', () => button('Zobrazit ovládání modelu')],
  ])('the focus on %s goes to "Zkusit znovu"', async (_, element) => {
    await renderWithI18n(viewer());
    await rendered();
    act(() => element().focus());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fire('webglcontextlost');
    await wait(1_100);
    expect(document.activeElement).toBe(button('Zkusit znovu'));
  });

  it('the message goes when the browser gives the context back', async () => {
    await lose();
    fire('webglcontextrestored');
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(inert()).toBe(false);
    expect(button('Zobrazit ovládání modelu').disabled).toBe(false);
  });

  it('a context back within a moment says nothing', async () => {
    await renderWithI18n(viewer());
    await rendered();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fire('webglcontextlost');
    fire('webglcontextrestored');
    await wait(2_000);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('"Zkusit znovu" draws the model again with the same view and area', async () => {
    const restore = vi.spyOn(ViewerController.prototype, 'restoreView');
    await renderWithI18n(viewer());
    await rendered();
    await userEvent.click(screen.getByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: 'Hlavice' }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fire('webglcontextlost');
    await wait(1_100);
    const lost = canvas();
    await userEvent.click(button('Zkusit znovu'));
    await rendered();
    expect(canvas()).not.toBe(lost);
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('application'));
    expect(chosenOption()).toBe('Hlavice');
    await waitFor(() => expect(restore).toHaveBeenCalledOnce());
    expect(restore.mock.calls[0]![0]).toHaveProperty('position');
  });

  /** Model downloads wait until the returned function lets them go. */
  function holdDownloads() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await gate;
        return new Response(OBJ, { status: 200 });
      }),
    );
    return release;
  }

  async function loseAndRetry() {
    fire('webglcontextlost');
    await wait(1_100);
    await userEvent.click(button('Zkusit znovu'));
  }

  it('a retry before the model was drawn keeps no view: the model is framed as usual', async () => {
    const restore = vi.spyOn(ViewerController.prototype, 'restoreView');
    const release = holdDownloads();
    await renderWithI18n(viewer());
    await screen.findByRole('application');
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await loseAndRetry();
    release();
    await rendered();
    expect(restore).not.toHaveBeenCalled();
  });

  it('a second loss while the model is loading again keeps the view from before the first', async () => {
    const restore = vi.spyOn(ViewerController.prototype, 'restoreView');
    await renderWithI18n(viewer());
    await rendered();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const release = holdDownloads();
    await loseAndRetry();
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
    await loseAndRetry();
    release();
    await rendered();
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
    expect(restore.mock.calls[1]![0]).toBe(restore.mock.calls[0]![0]);
  });

  it('#724 a view kept for one model does not come back after a loss on another', async () => {
    const restore = vi.spyOn(ViewerController.prototype, 'restoreView');
    const models = [
      { id: 'femur', url: '/api/models/femur/file' },
      { id: 'tibia', url: '/api/models/tibia/file' },
    ];
    const view = await renderWithI18n(viewer({ models }));
    await rendered();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await loseAndRetry();
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
    await rendered();
    const release = holdDownloads();
    view.update(viewer({ models, activeModelId: 'tibia' }));
    await loseAndRetry();
    view.update(viewer({ models, activeModelId: 'femur' }));
    release();
    await rendered();
    expect(restore).toHaveBeenCalledTimes(1);
  });

  it('what the old scene still says after a retry changes nothing', async () => {
    const init = vi.spyOn(ViewerController.prototype, 'init');
    await renderWithI18n(viewer());
    await rendered();
    const old = (init.mock.contexts[0] as unknown as { callbacks: Record<string, (...args: unknown[]) => void> })
      .callbacks;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    holdDownloads();
    await loseAndRetry();
    await waitFor(() => expect(button('Zrušit načítání')).toBeTruthy());
    act(() => {
      old.onBusyChange!(null);
      old.onProgress!(100, 'done');
      old.onError!(new Error('late'), { modelId: 'femur' });
    });
    expect(button('Zrušit načítání')).toBeTruthy();
    expect(screen.queryByText('Model se nepodařilo zobrazit')).toBeNull();
  });

  it('a retry that gets no context stays in the lost state and says so; a later one draws', async () => {
    let webgl = true;
    await lose({ detectWebGL2: () => webgl });
    webgl = false;
    await userEvent.click(button('Zkusit znovu'));
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(screen.getByText('Zatím to nejde (pokus 1). Zkuste to za chvíli znovu.')).toBeTruthy();
    expect(screen.queryByText('3D scénu nelze zobrazit')).toBeNull();
    expect(document.activeElement).toBe(button('Zkusit znovu'));
    // A second press changes the text, so it is announced and seen.
    await userEvent.click(button('Zkusit znovu'));
    expect(screen.getByText('Zatím to nejde (pokus 2). Zkuste to za chvíli znovu.')).toBeTruthy();
    webgl = true;
    await userEvent.click(button('Zkusit znovu'));
    await rendered();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('"Zkusit znovu" keeps the transparency and the background', async () => {
    const background = vi.spyOn(ViewerController.prototype, 'setBackground');
    await renderWithI18n(viewer());
    await rendered();
    await userEvent.click(button('Zobrazit vzhled'));
    fireEvent.change(screen.getByRole('slider'), { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText('Pozadí'), { target: { value: 'color' } });
    fireEvent.change(screen.getByLabelText('Barva pozadí'), { target: { value: '#ff0000' } });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fire('webglcontextlost');
    await wait(1_100);
    background.mockClear();
    await userEvent.click(button('Zkusit znovu'));
    await rendered();
    // The panel stays as it was, open; the new scene gets what it says.
    expect(background).toHaveBeenCalledWith({ type: 'color', value: '#ff0000' });
    expect(button('Skrýt vzhled')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('slider').value).toBe('90');
    expect(screen.getByLabelText<HTMLInputElement>('Barva pozadí').value).toBe('#ff0000');
  });

  it('"Zkusit znovu" in full screen stays in it', async () => {
    await renderWithI18n(viewer());
    await rendered();
    await userEvent.click(button('Celá obrazovka'));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fire('webglcontextlost');
    await wait(1_100);
    await userEvent.click(button('Zkusit znovu'));
    await rendered();
    expect(document.querySelector('[data-fullscreen-root]')!.getAttribute('data-fullscreen')).toBe('fallback');
  });

  it('a model that cannot be shown has its own notice, not the one of the lost context', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 })),
    );
    await renderWithI18n(viewer());
    await waitFor(() => expect(document.querySelector('[data-viewer-state="unavailable"]')).not.toBeNull());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fire('webglcontextlost');
    await wait(1_100);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('without WebGL 2 a host with its own list is promised none', async () => {
    await renderWithI18n(viewer({ detectWebGL2: () => false, areaList: 'hidden' }));
    expect(screen.getByText('3D scénu nelze zobrazit')).toBeTruthy();
    expect(screen.queryByText(/vybírat v seznamu/)).toBeNull();
  });

  it('leaving while the wait runs leaves no timer behind', async () => {
    const { unmount } = await renderWithI18n(viewer());
    await rendered();
    const cleared = vi.spyOn(window, 'clearTimeout');
    const scheduled = vi.spyOn(window, 'setTimeout');
    fire('webglcontextlost');
    const at = scheduled.mock.calls.findIndex(([, ms]) => ms === 1_000);
    const timer = scheduled.mock.results[at]!.value as number;
    unmount();
    expect(cleared).toHaveBeenCalledWith(timer);
  });

  it('leaving shows and schedules nothing', async () => {
    const { unmount } = await renderWithI18n(viewer());
    await rendered();
    const left = canvas();
    const added = vi.spyOn(window, 'setTimeout');
    unmount();
    expect(added.mock.calls.filter(([, ms]) => ms === 1_000)).toEqual([]);
    left.dispatchEvent(new Event('webglcontextlost'));
    expect(screen.queryByText(TITLE)).toBeNull();
  });
});
