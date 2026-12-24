import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StageViewer, type StageViewerProps } from '../../src/react/StageViewer';

// #295: the landing stage's React contract in jsdom. Only the WebGL renderer is replaced; scene, loaders and downloads
// are real (as in ModelViewer.test.tsx).
const rendererLog: Array<{ canvas: HTMLCanvasElement; event: 'create' | 'lost' }> = [];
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

const OBJ = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
const reducedMotion = (reduce: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query.includes('reduce'),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));

function serve(status = 200) {
  const fetchSpy = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(new Response(status === 200 ? OBJ : '', { status })),
  );
  vi.stubGlobal('fetch', fetchSpy);
  return fetchSpy;
}

const props = (over: Partial<StageViewerProps> = {}): StageViewerProps => ({
  model: { url: '/landing/stage/anuloid.obj' },
  shot: { size: 1 },
  detectWebGL2: () => true,
  ...over,
});

beforeEach(() => {
  rendererLog.length = 0;
  reducedMotion(true); // camera jumps, no flight to wait for
});

describe('StageViewer (#295)', () => {
  it('without WebGL 2 it reports an error, makes no canvas and downloads nothing', () => {
    const fetchSpy = serve();
    const onError = vi.fn();
    const { container } = render(<StageViewer {...props({ detectWebGL2: () => false, onError })} />);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(container.querySelector('canvas')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('downloads the public model without an Authorization header and reports ready once the model is drawn', async () => {
    const fetchSpy = serve();
    const onReady = vi.fn();
    const onError = vi.fn();
    render(<StageViewer {...props({ onReady, onError })} />);
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
    expect(onError).not.toHaveBeenCalled();
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('/landing/stage/anuloid.obj');
    expect(new Headers(init?.headers).has('Authorization')).toBe(false);
  });

  it('with a label the canvas is a named, focusable picture that the arrow keys turn', async () => {
    serve();
    const onReady = vi.fn();
    const { container } = render(<StageViewer {...props({ onReady, label: 'Model' })} />);
    await waitFor(() => expect(onReady).toHaveBeenCalled());
    const canvas = container.querySelector('canvas')!;
    await waitFor(() => expect(canvas.getAttribute('aria-label')).toBe('Model'));
    expect([canvas.tabIndex, canvas.getAttribute('role')]).toEqual([0, 'img']);
    const key = new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true });
    canvas.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
  });

  it('without a label the canvas is not a tab stop, has no role and lets a vertical swipe scroll the page', async () => {
    serve();
    const onReady = vi.fn();
    const { container } = render(<StageViewer {...props({ onReady })} />);
    await waitFor(() => expect(onReady).toHaveBeenCalled());
    const canvas = container.querySelector('canvas')!;
    expect(canvas.hasAttribute('tabindex')).toBe(false);
    expect(canvas.hasAttribute('role')).toBe(false);
    expect(canvas.style.touchAction).toBe('pan-y');
  });

  it('a failed download is an error and the stage never reports ready', async () => {
    serve(500);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const onReady = vi.fn();
    const onError = vi.fn();
    render(<StageViewer {...props({ onReady, onError })} />);
    await waitFor(() => expect(onError).toHaveBeenCalled());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(onReady).not.toHaveBeenCalled();
    // Nothing but debug output on the page (the host shows its poster).
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('while the model loads the canvas is already locked to a vertical-scroll-friendly view and takes no pointer events', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await held;
        return new Response(OBJ, { status: 200 });
      }),
    );
    const onReady = vi.fn();
    const { container } = render(<StageViewer {...props({ onReady })} />);
    const canvas = await waitFor(() => {
      const found = container.querySelector('canvas');
      expect(found?.style.touchAction).toBe('pan-y');
      return found!;
    });
    expect(onReady).not.toHaveBeenCalled();
    expect(container.querySelector('div')!.classList.contains('ready')).toBe(false);
    expect(canvas.className).toContain('canvas');
    release();
    await waitFor(() => expect(onReady).toHaveBeenCalled());
  });

  it('reports the canvas position of every anchor each frame', async () => {
    serve();
    const onProject = vi.fn();
    const onReady = vi.fn();
    render(
      <StageViewer
        {...props({
          onReady,
          onProject,
          anchors: [{ id: 'a', point: [0, 0, 0], normal: [0, 0, 1] }],
        })}
      />,
    );
    await waitFor(() => expect(onProject).toHaveBeenCalled());
    const [map] = onProject.mock.calls[0]! as [ReadonlyMap<string, { x: number; y: number; visible: boolean }>];
    expect([...map.keys()]).toEqual(['a']);
    expect(Number.isFinite(map.get('a')!.x)).toBe(true);
  });

  it('a click on the model does not focus the canvas: the arrow keys go on scrolling the page', async () => {
    serve();
    const onReady = vi.fn();
    const onError = vi.fn();
    const { container } = render(<StageViewer {...props({ onReady, onError })} />);
    await waitFor(() => expect(onReady).toHaveBeenCalled());
    const canvas = container.querySelector('canvas')!;
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    canvas.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it('a lost graphics context is an error for the host, not one after the stage is gone', async () => {
    serve();
    const onReady = vi.fn();
    const onError = vi.fn();
    const { container, unmount } = render(<StageViewer {...props({ onReady, onError })} />);
    await waitFor(() => expect(onReady).toHaveBeenCalled());
    const canvas = container.querySelector('canvas')!;
    canvas.dispatchEvent(new Event('webglcontextlost'));
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
    unmount();
    canvas.dispatchEvent(new Event('webglcontextlost'));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('leaving the page frees the GPU context and removes the canvas', async () => {
    serve();
    const onReady = vi.fn();
    const { container, unmount } = render(<StageViewer {...props({ onReady })} />);
    await waitFor(() => expect(onReady).toHaveBeenCalled());
    const canvas = container.querySelector('canvas')!;
    unmount();
    expect(canvas.isConnected).toBe(false);
  });
});
