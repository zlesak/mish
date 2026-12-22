import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Activity, StrictMode, Suspense } from 'react';
import { act, render } from '@testing-library/react';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseArea } from '../areas';
import { renderWithI18n } from '../i18n';
import type { ViewerArea } from '../../src/react/areas';
import { ModelViewer } from '../../src/react/ModelViewer';
import { ViewerErrorBoundary } from '../../src/react/ViewerErrorBoundary';

// New (the old viewer had no component of its own): the React contract of #20 / #39 in jsdom. Only the WebGL renderer
// is replaced; scene, loaders and downloads are real.

vi.mock('../../src/scene/SceneSetup', async (importOriginal) => {
  const { SceneSetup } = await importOriginal<typeof import('../../src/scene/SceneSetup')>();
  return {
    SceneSetup: {
      ...SceneSetup,
      createRenderer: (canvas: HTMLCanvasElement) => {
        rendererLog.push({ canvas, event: 'create' });
        return {
          domElement: canvas,
          render: vi.fn(),
          setSize: vi.fn(),
          setPixelRatio: vi.fn(),
          setAnimationLoop: vi.fn(),
          dispose: vi.fn(),
          forceContextLoss: vi.fn(() => rendererLog.push({ canvas, event: 'lost' })),
        };
      },
    },
  };
});

const rendererLog: Array<{ canvas: HTMLCanvasElement; event: 'create' | 'lost' }> = [];
const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
const models = [{ id: 'femur', url: '/api/models/femur/file' }];
const areas: ViewerArea[] = [
  { textureId: 'mask', color: '#ff0000', label: 'Hlavice' },
  { textureId: 'mask', color: '#00ff00', label: 'Krček' },
];

function network() {
  const requests: Array<{ url: string; init: RequestInit; release: () => void; fail: (status: number) => void }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          requests.push({
            url,
            init,
            release: () => resolve(new Response(OBJ, { status: 200 })),
            fail: (status) => resolve(new Response('', { status })),
          });
        }),
    ),
  );
  return requests;
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
});

const viewer = (extra: Partial<Parameters<typeof ModelViewer>[0]> = {}) => (
  <ModelViewer
    models={models}
    activeModelId="femur"
    areas={areas}
    modelName="Stehenní kost"
    getToken={() => 'token-1'}
    detectWebGL2={() => true}
    {...extra}
  />
);

describe('ModelViewer', () => {
  it('names the scene, makes it focusable and describes its keys (#39)', async () => {
    network();
    await renderWithI18n(viewer());

    const canvas = await screen.findByRole('application', { name: 'Interaktivní 3D scéna: Stehenní kost' });
    expect(canvas.tabIndex).toBe(0);
    expect(canvas.getAttribute('aria-keyshortcuts')).toContain('ArrowLeft');
    const hint = document.getElementById(canvas.getAttribute('aria-describedby')!);
    expect(hint?.textContent).toContain('šipky');
  });

  it('shows progress with a cancel button; cancelling aborts the download and offers to load again', async () => {
    const requests = network();
    await renderWithI18n(viewer());

    const cancel = await screen.findByRole('button', { name: 'Zrušit načítání' });
    expect(screen.getByRole('progressbar', { name: 'Průběh načítání modelu' })).toBeTruthy();
    expect(new Headers(requests[0]!.init.headers).get('Authorization')).toBe('Bearer token-1');

    await userEvent.click(cancel);
    expect(requests[0]!.init.signal!.aborted).toBe(true);
    const retry = await screen.findByRole('button', { name: 'Načíst znovu' });

    await userEvent.click(retry);
    await waitFor(() => expect(requests).toHaveLength(2));
    requests[1]!.release();
    await waitFor(() => expect(document.querySelector('[data-rendered-model="femur"]')).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Zrušit načítání' })).toBeNull();
  });

  it('cancels the download when the viewer leaves the page', async () => {
    const requests = network();
    const { unmount } = await renderWithI18n(viewer());
    await waitFor(() => expect(requests).toHaveLength(1));

    unmount();

    expect(requests[0]!.init.signal!.aborted).toBe(true);
  });

  it('shows an error with retry when the model cannot be downloaded; the rest of the page stays', async () => {
    const requests = network();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onError = vi.fn();
    await renderWithI18n(
      <>
        <p>Text kapitoly</p>
        {viewer({ onError })}
      </>,
    );
    await waitFor(() => expect(requests).toHaveLength(1));
    requests[0]!.fail(500);

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('nepodařilo'));
    expect(screen.getByRole('button', { name: 'Zkusit znovu' })).toBeTruthy();
    expect(screen.getByText('Text kapitoly')).toBeTruthy();
    expect(onError).toHaveBeenCalled();
  });

  it('selects areas from the list – the keyboard alternative of clicking on the model', async () => {
    network();
    const onAreaSelect = vi.fn();
    await renderWithI18n(viewer({ onAreaSelect }));

    const box = await screen.findByRole('combobox', { name: 'Oblasti modelu' });
    box.focus();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');

    expect(onAreaSelect).toHaveBeenCalledWith(areas[1], undefined);
    expect((box as HTMLInputElement).value).toBe('Krček');
    expect(screen.getByText('Vybraná oblast: Krček').getAttribute('role')).toBe('status');
    await userEvent.keyboard('{ArrowDown}');
    expect(document.querySelectorAll('[role="option"][aria-selected="true"]')).toHaveLength(1);
    await userEvent.keyboard('{Escape}');

    await userEvent.click(screen.getByRole('button', { name: 'Zrušit výběr oblasti' }));
    expect(onAreaSelect).toHaveBeenLastCalledWith(null, undefined);
  });

  it('without WebGL 2 shows a clear message, the poster and the area list instead of an empty canvas', async () => {
    const onAreaSelect = vi.fn();
    await renderWithI18n(
      viewer({ detectWebGL2: () => false, poster: { src: '/thumb.jpg', alt: 'Náhled stehenní kosti' }, onAreaSelect }),
    );

    expect(await screen.findByText('3D scénu nelze zobrazit')).toBeTruthy();
    expect(screen.queryByRole('application')).toBeNull();
    expect(screen.getByRole('img', { name: 'Náhled stehenní kosti' })).toBeTruthy();
    await chooseArea(userEvent.setup(), 'Hlavice');
    expect(onAreaSelect).toHaveBeenCalledWith(areas[0]);
    expect(screen.getByText('Vybraná oblast: Hlavice')).toBeTruthy();
  });
});

describe('#528 StrictMode', () => {
  it('leaves exactly one live scene', async () => {
    const requests = network();
    rendererLog.length = 0;
    const onError = vi.fn();
    const i18n = await createI18n({ language: 'cs', namespaces: ['viewer'] });
    // StrictMode at the root, as in an app: React then mounts, cleans up and mounts the effect again.
    render(
      <StrictMode>
        <I18nextProvider i18n={i18n}>
          <Suspense fallback={null}>{viewer({ onError })}</Suspense>
        </I18nextProvider>
      </StrictMode>,
    );
    await waitFor(() => expect(requests).toHaveLength(1));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

    const created = rendererLog.filter((e) => e.event === 'create').map((e) => e.canvas);
    const lost = rendererLog.filter((e) => e.event === 'lost').map((e) => e.canvas);
    expect(created.filter((canvas) => !lost.includes(canvas))).toEqual([screen.getByRole('application')]);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('DEVCR-V3 round 2', () => {
  it('F4: hidden and shown again (Activity), the scene gets a fresh canvas, never the one whose context was lost', async () => {
    network();
    rendererLog.length = 0;
    const i18n = await createI18n({ language: 'cs', namespaces: ['viewer'] });
    const ui = (mode: 'visible' | 'hidden') => (
      <I18nextProvider i18n={i18n}>
        <Suspense fallback={null}>
          <Activity mode={mode}>{viewer()}</Activity>
        </Suspense>
      </I18nextProvider>
    );
    const view = render(ui('visible'));
    await screen.findByRole('application');
    view.rerender(ui('hidden'));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    view.rerender(ui('visible'));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

    const lost = rendererLog.filter((e) => e.event === 'lost').map((e) => e.canvas);
    const created = rendererLog.filter((e) => e.event === 'create').map((e) => e.canvas);
    expect(created).toHaveLength(2);
    expect(lost).toEqual([created[0]]);
    expect(created[1]).not.toBe(created[0]);
    expect(document.querySelectorAll('canvas[role="application"]')).toHaveLength(1);
    expect(document.querySelector('[data-viewer-state="error"]')).toBeNull();
  });

  it('F5: after Cancel the focus goes to "Načíst znovu", after Retry to the new scene', async () => {
    const requests = network();
    await renderWithI18n(viewer());
    const cancel = await screen.findByRole('button', { name: 'Zrušit načítání' });
    cancel.focus();
    await userEvent.keyboard('{Enter}');
    const retry = await screen.findByRole('button', { name: 'Načíst znovu' });
    await waitFor(() => expect(document.activeElement).toBe(retry));

    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(requests).toHaveLength(2));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('application')));
  });

  it('N2: the progress live region exists before its text changes', async () => {
    const requests = network();
    await renderWithI18n(viewer());
    const region = await screen.findByTestId('progress-status');
    expect(region.getAttribute('role')).toBe('status');
    await waitFor(() => expect(region.textContent).not.toBe(''));
    requests[0]!.release();
    await waitFor(() => expect(document.querySelector('[data-rendered-model]')).not.toBeNull());
    expect(screen.getByTestId('progress-status')).toBe(region);
    expect(region.textContent).toBe('');
  });
});

describe('ViewerErrorBoundary', () => {
  it('keeps a crash inside the scene and lets the user mount it again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let crash = true;
    function Scene() {
      if (crash) throw new Error('WebGL context lost');
      return <p>scéna</p>;
    }
    const onError = vi.fn();
    await renderWithI18n(
      <>
        <ViewerErrorBoundary onError={onError} fallback={(reset) => <button onClick={reset}>znovu</button>}>
          <Scene />
        </ViewerErrorBoundary>
        <p>zbytek stránky</p>
      </>,
    );

    expect(screen.getByText('zbytek stránky')).toBeTruthy();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'WebGL context lost' }));
    crash = false;
    await userEvent.click(screen.getByRole('button', { name: 'znovu' }));
    expect(screen.getByText('scéna')).toBeTruthy();
  });
});
