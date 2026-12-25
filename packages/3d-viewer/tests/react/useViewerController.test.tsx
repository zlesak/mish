import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DownloadError } from '../../src/scene/download';
import type { ViewerController } from '../../src/scene/ViewerController';
import { useSceneSync, useViewerController, type ViewerStage } from '../../src/react/useViewerController';

type Callbacks = Required<NonNullable<ConstructorParameters<typeof ViewerController>[0]>>;
const made = vi.hoisted(() => ({ callbacks: [] as unknown[], controllers: [] as Record<string, unknown>[] }));

vi.mock('../../src/scene/ViewerController', () => ({
  ViewerController: class {
    init = vi.fn(() => Promise.resolve());
    getCameraActions = vi.fn(() => null);
    getView = vi.fn(() => ({ position: [1, 2, 3], target: [0, 0, 0] }));
    cancelLoading = vi.fn();
    dispose = vi.fn();
    setMaskOpacity = vi.fn();
    setBackground = vi.fn(() => Promise.resolve());
    restoreDefaultBackground = vi.fn(() => Promise.resolve());
    constructor(callbacks: unknown) {
      made.callbacks.push(callbacks);
      made.controllers.push(this as unknown as Record<string, unknown>);
    }
  },
}));

const models = [{ id: 'a', url: '/a.glb', mainTextureUrl: '/a.png' }];
const scene = () => made.callbacks.at(-1) as Callbacks;
const controller = () => made.controllers.at(-1) as unknown as ViewerController;

async function setup({ webgl = true } = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const onUnavailable = vi.fn();
  const onError = vi.fn();
  const stage = {
    latestRef: { current: { models, activeModelId: 'a', onUnavailable, onError } },
    canvasHostRef: { current: host },
    canvasRef: { current: null },
    cubeRef: { current: null },
    hintId: 'hint',
    labelRef: { current: 'Scéna' },
  } as unknown as ViewerStage;
  const selection = {
    selectArea: vi.fn(),
    setUnmatchedPick: vi.fn(),
    setFailedHighlight: vi.fn(),
    retryRef: { current: null },
  };
  const parts = { onAsIs: vi.fn(), onUnavailable: vi.fn() };
  const detectWebGL2 = () => webgl;
  const hook = renderHook(
    (activeModelId: string) => useViewerController({ models, activeModelId, detectWebGL2 }, stage, selection, parts),
    { initialProps: 'a' },
  );
  await act(async () => {});
  return { ...hook, host, onUnavailable, onError };
}

beforeEach(() => {
  made.callbacks = [];
  made.controllers = [];
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('useViewerController', () => {
  it('makes one canvas and controller, and takes both away', async () => {
    const { result, host, unmount } = await setup();
    const made = controller();
    expect(result.current.controller).toBe(made);
    expect(host.querySelector('canvas')!.getAttribute('aria-describedby')).toBe('hint');
    unmount();
    expect(made.dispose).toHaveBeenCalled();
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('is loading until the active model is drawn', async () => {
    const { result } = await setup();
    act(() => scene().onBusyChange('show-model'));
    expect(result.current.state).toBe('loading');
    act(() => scene().onBusyChange(null));
    // The queue is empty but the model is not drawn: still loading.
    expect(result.current.state).toBe('loading');
    act(() => scene().onModelRendered('a'));
    expect(result.current.state).toBe('idle');
    expect(result.current.onScreen).toBe(true);
  });

  it('says which textures are not there', async () => {
    const { result } = await setup();
    act(() => scene().onError(new Error('lost'), { modelId: 'a', textureUrl: '/a.png' }));
    expect(result.current.isMissing('/a.png')).toBe(true);
    act(() => scene().onTextureLoaded('/a.png'));
    expect(result.current.isMissing('/a.png')).toBe(false);
  });

  it('tells a failed model from one that is not there', async () => {
    const failed = await setup();
    act(() => scene().onError(new Error('broken'), { modelId: 'a' }));
    expect(failed.result.current.state).toBe('error');
    expect(failed.result.current.toolsOff).toBe(true);
    expect(failed.onError).toHaveBeenCalledOnce();
    const gone = await setup();
    act(() => scene().onError(new DownloadError('/a.glb', 404, 'Not Found'), { modelId: 'a' }));
    expect(gone.result.current.state).toBe('unavailable');
    expect(gone.onUnavailable).toHaveBeenCalledWith('a');
  });

  it('says so of a cancelled load', async () => {
    const { result } = await setup();
    act(() => scene().onProgress(10, 'downloading-model'));
    act(() => result.current.cancel());
    expect(controller().cancelLoading).toHaveBeenCalled();
    expect(result.current.state).toBe('cancelled');
    expect(result.current.statusCancelled).toBe(true);
    expect(result.current.progress).toBeNull();
  });

  it('says a lost context only after it did not come back, and makes a new scene on request', async () => {
    const { result, host } = await setup();
    act(() => scene().onModelRendered('a'));
    vi.useFakeTimers();
    act(() => void host.querySelector('canvas')!.dispatchEvent(new Event('webglcontextlost')));
    expect(result.current.lost).toBe(false);
    act(() => vi.advanceTimersByTime(1_100));
    expect(result.current.state).toBe('lost');
    const old = controller();
    await act(async () => expect(result.current.redraw()).toBe(true));
    expect(old.dispose).toHaveBeenCalled();
    expect(made.controllers).toHaveLength(2);
    expect(result.current.viewRef.current?.modelId).toBe('a');
    expect(result.current.lost).toBe(false);
  });

  it('keeps the lost state where no new context is given', async () => {
    const { result } = await setup({ webgl: false });
    act(() => expect(result.current.redraw()).toBe(false));
    expect(result.current.refused).toBe(1);
    expect(made.controllers).toHaveLength(1);
  });

  it('passes the opacity and the background on', async () => {
    const { result } = await setup();
    const head = { textureId: 'parts', color: '#ff0000' };
    act(() => result.current.changeOpacity(0.2, head));
    expect(result.current.maskOpacity).toBe(0.2);
    expect(controller().setMaskOpacity).toHaveBeenCalledWith(0.2, { modelId: 'a', ...head });
    result.current.changeBackground({ type: 'color', value: '#000000' });
    result.current.changeBackground(null);
    expect(controller().setBackground).toHaveBeenCalledOnce();
    expect(controller().restoreDefaultBackground).toHaveBeenCalledOnce();
  });
});

describe('useSceneSync', () => {
  it('tells the controller what to show and restores the kept camera once', () => {
    const sync = vi.fn();
    const restoreView = vi.fn(() => Promise.resolve());
    const controller = { sync, restoreView } as unknown as ViewerController;
    const viewRef = { current: { modelId: 'a', view: {} as never } };
    const noModelRef = { current: false };
    const restoredRef: { current: ViewerController | null } = { current: null };
    const { rerender } = renderHook(
      (color: string) =>
        useSceneSync(
          { controller, viewRef, restoredRef, noModel: true, noModelRef },
          {
            models,
            activeModelId: 'a',
            activeTextureId: null,
            highlight: { textureId: 'parts', color },
            correctArea: undefined,
            highlightOn: 'main',
          },
        ),
      { initialProps: '#ff0000' },
    );
    rerender('#ff0000');
    rerender('#00ff00');
    expect(sync).toHaveBeenCalledTimes(2);
    expect(restoreView).toHaveBeenCalledOnce();
    expect(noModelRef.current).toBe(true);
  });
});
