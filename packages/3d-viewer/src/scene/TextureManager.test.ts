import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TextureManager } from './TextureManager';
import { Model } from './Model';

// Ported from the old core/TextureManager.test.ts (8 tests). Textures are now downloaded with fetch (R16) instead of
// THREE.FileLoader, and the worker is injected instead of stubbing the global Worker.
type Internals = {
  isPixelChanged(...args: unknown[]): boolean;
  triangleHasChange(...args: unknown[]): boolean;
  findMaskCenterOn3DSurface(...args: unknown[]): THREE.Vector3 | null;
};
const internals = (manager: TextureManager) => manager as unknown as Internals;

describe('TextureManager', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('adds and removes textures on a model through the manager api', async () => {
    const manager = new TextureManager();
    const model = new Model('model-1', '/model.glb');
    const loadedTexture = new THREE.Texture();
    const restoreBaseMaterials = vi.spyOn(model, 'restoreBaseMaterials');

    vi.spyOn(manager, 'loadTextureWithAuth').mockResolvedValue(loadedTexture);

    await manager.addMainTexture('/textures/main.png', model, { Authorization: 'Bearer token' });
    await manager.addOtherTexture('/textures/mask.png', 'mask-1', model, { Authorization: 'Bearer token' });

    expect(model.loadedMainTexture).toBe(loadedTexture);
    expect(model.getOtherTexture('mask-1')?.texture).toBe(loadedTexture);

    await manager.removeMainTexture(model);
    await manager.removeOtherTexture(model, 'mask-1');

    expect(model.loadedMainTexture).toBeNull();
    expect(model.getOtherTexture('mask-1')).toBeUndefined();
    expect(restoreBaseMaterials).toHaveBeenCalled();
  });

  it('does not load duplicate secondary textures and clears all secondary textures', async () => {
    const manager = new TextureManager();
    const model = new Model('model-1', '/model.glb');
    model.addOtherTexture('existing', new THREE.Texture());
    model.addOtherTexture('second', new THREE.Texture());

    const loadTexture = vi.spyOn(manager, 'loadTextureWithAuth');
    const removeOtherTexture = vi.spyOn(manager, 'removeOtherTexture');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await manager.addOtherTexture('/textures/existing.png', 'existing', model, {});
    await manager.removeOtherTextures(model);

    expect(loadTexture).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith('addOtherTexture: textureId already present', 'existing');
    expect(removeOtherTexture).toHaveBeenCalledTimes(2);
  });

  it('switches to main texture when missing secondary texture and applies available textures', async () => {
    vi.useFakeTimers();
    const manager = new TextureManager();
    const model = new Model('model-1', '/model.glb');
    const mainTexture = new THREE.Texture();
    const otherTexture = new THREE.Texture();
    const applyTexture = vi.spyOn(model, 'applyTexture');

    model.setMainTexture('/textures/main.png', mainTexture);
    model.addOtherTexture('mask-1', otherTexture);

    const fallbackPromise = manager.switchOtherTexture('missing', model);
    await vi.runAllTimersAsync();
    const fallback = await fallbackPromise;
    expect(fallback.lastSelectedTextureId).toBeNull();
    expect(applyTexture).toHaveBeenCalledWith(mainTexture);

    const switchedPromise = manager.switchOtherTexture('mask-1', model);
    await vi.runAllTimersAsync();
    const switched = await switchedPromise;
    expect(switched.lastSelectedTextureId).toBe('mask-1');
    expect(applyTexture).toHaveBeenCalledWith(otherTexture);

    const noMain = new Model('model-2', '/model.glb');
    const restoreBaseMaterials = vi.spyOn(noMain, 'restoreBaseMaterials');
    const mainResult = await manager.switchToMainTexture(noMain);
    expect(mainResult.lastSelectedTextureId).toBeNull();
    expect(restoreBaseMaterials).toHaveBeenCalled();

    vi.useRealTimers();
  });

  it('handles early exits in mask application and converts hex colors', async () => {
    const manager = new TextureManager();
    const model = new Model('model-1', '/model.glb');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(await manager.applyMaskToMainTexture(model, 'mask-1', '#ff0000', vi.fn())).toBeNull();

    model.setMainTexture('/textures/main.png', new THREE.Texture());
    expect(await manager.applyMaskToMainTexture(model, 'missing', '#ff0000', vi.fn())).toBeNull();
    expect(error).toHaveBeenCalledWith('Mask texture not found:', 'missing');

    const otherTexture = new THREE.Texture();
    model.addOtherTexture('mask-1', otherTexture);
    const partialResult = await manager.applyMaskToMainTexture(model, 'mask-1', '#abc', vi.fn());
    expect(partialResult).toEqual({ model, lastSelectedTextureId: 'mask-1' });
    expect(manager.hexToRgb('#abc')).toEqual({ r: 170, g: 187, b: 204 });
  });

  it('computes a surface normal for the closest triangle', () => {
    const manager = new TextureManager();
    const model = new Model('model-1', '/model.glb');
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    mesh.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const group = new THREE.Group();
    group.add(mesh);
    model.modelLoader = group;

    const normal = manager.getSurfaceNormal(model, new THREE.Vector3(0.2, 0.2, 0));

    expect(normal.z).toBeGreaterThan(0);
    expect(manager.getSurfaceNormal(model, new THREE.Vector3(10, 10, 10))).toBeInstanceOf(THREE.Vector3);
  });

  it('loads textures with progress callbacks and handles image and download failures', async () => {
    const manager = new TextureManager();
    const progress = vi.fn();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      headers: { get: () => '10' },
      body: {
        getReader: () => ({
          read: vi
            .fn()
            .mockResolvedValueOnce({ done: false, value: new Uint8Array(5) })
            .mockResolvedValueOnce({ done: false, value: new Uint8Array(5) })
            .mockResolvedValueOnce({ done: true, value: undefined }),
        }),
      },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:texture');
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);

    const originalCreateElement = document.createElement.bind(document);
    let imageOutcome: 'load' | 'error' = 'load';
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const element = originalCreateElement(tagName);
      if (tagName === 'img') {
        const img = element as HTMLImageElement;
        Object.defineProperty(img, 'src', {
          configurable: true,
          set() {
            if (imageOutcome === 'load') img.onload?.(new Event('load'));
            else img.onerror?.(new Event('error'));
          },
        });
      }
      return element;
    }) as typeof document.createElement);

    const texture = await manager.loadTextureWithAuth(
      '/textures/main.png',
      { Authorization: 'Bearer token' },
      progress,
    );

    expect(texture).toBeInstanceOf(THREE.Texture);
    expect(fetchMock).toHaveBeenCalledWith(
      '/textures/main.png',
      expect.objectContaining({ headers: { Authorization: 'Bearer token' } }),
    );
    expect(progress).toHaveBeenNthCalledWith(1, 0, 'preparing');
    expect(progress).toHaveBeenNthCalledWith(2, 50, 'downloading-texture');
    expect(progress).toHaveBeenLastCalledWith(100, 'texture-loaded');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:texture');

    // Without Content-Length the progress is indeterminate (-1), as in the old FileLoader version.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        headers: { get: () => null },
        body: null,
        arrayBuffer: async () => new ArrayBuffer(3),
      })),
    );
    progress.mockClear();
    await manager.loadTextureWithAuth('/textures/unknown-length.png', {}, progress);
    expect(progress).toHaveBeenCalledWith(-1, 'downloading-texture');

    imageOutcome = 'error';
    await expect(manager.loadTextureWithAuth('/textures/error.png', {})).rejects.toBeInstanceOf(Event);

    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404, statusText: 'Not Found' })),
    );
    await expect(manager.loadTextureWithAuth('/textures/fail.png', {}, progress)).rejects.toThrow('404');
    expect(error).toHaveBeenCalledWith('Error loading texture:', expect.any(Error));
  });

  it('applies texture masks via worker and exposes helper branches', async () => {
    const model = new Model('model-1', '/model.glb');
    const mainTexture = new THREE.Texture();
    const maskTexture = new THREE.Texture();
    mainTexture.image = { width: 2, height: 2 } as never;
    maskTexture.image = { width: 2, height: 2 } as never;
    model.setMainTexture('/textures/main.png', mainTexture);
    model.addOtherTexture('mask-1', maskTexture);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0.25, 0.75, 0.75, 0.75, 0.25, 0.25]), 2));
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    const group = new THREE.Group();
    group.add(mesh);
    model.modelLoader = group;

    const ctx = {
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({
        data: Uint8ClampedArray.from([0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]),
      })),
      putImageData: vi.fn(),
    };
    const maskCtx = {
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({
        data: Uint8ClampedArray.from([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]),
      })),
      putImageData: vi.fn(),
    };
    const canvases = [
      { width: 0, height: 0, getContext: () => ctx },
      { width: 0, height: 0, getContext: () => maskCtx },
    ];
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName === 'canvas') {
        return canvases.shift() as unknown as HTMLCanvasElement;
      }
      return originalCreateElement(tagName);
    }) as typeof document.createElement);

    class WorkerMock {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      postMessage = vi.fn((payload: { mainData: ArrayBuffer }) => {
        this.onmessage?.({ data: { mainData: payload.mainData } } as MessageEvent);
      });
      terminate = vi.fn();
    }
    const manager = new TextureManager(() => new WorkerMock() as unknown as Worker);
    vi.spyOn(internals(manager), 'findMaskCenterOn3DSurface').mockReturnValue(new THREE.Vector3(1, 1, 1));

    const renderFn = vi.fn();
    const result = await manager.applyMaskToMainTexture(model, 'mask-1', '#ff0000', renderFn, 0.25);

    expect(result?.lastSelectedTextureId).toBe('mask-1');
    expect(result?.maskCenter).toBeInstanceOf(THREE.Vector3);
    expect(renderFn).toHaveBeenCalledTimes(1);
    expect(
      internals(manager).isPixelChanged(
        new Uint8ClampedArray([0, 0, 0, 0]),
        new Uint8ClampedArray([40, 0, 0, 0]),
        0,
        0,
        1,
        1,
      ),
    ).toBe(true);
    expect(
      internals(manager).isPixelChanged(
        new Uint8ClampedArray([0, 0, 0, 0]),
        new Uint8ClampedArray([10, 0, 0, 0]),
        -1,
        0,
        1,
        1,
      ),
    ).toBe(false);
    expect(
      internals(manager).triangleHasChange(
        0,
        0,
        1,
        0,
        0,
        1,
        new Uint8ClampedArray([0, 0, 0, 0]),
        new Uint8ClampedArray([100, 0, 0, 0]),
        1,
        1,
      ),
    ).toBe(false);
    expect(
      internals(manager).findMaskCenterOn3DSurface(
        new Model('x', '/x'),
        new Uint8ClampedArray(),
        new Uint8ClampedArray(),
        1,
        1,
      ),
    ).toBeInstanceOf(THREE.Vector3);
  });

  it('computes real mask centers and handles worker onerror branch', async () => {
    const model = new Model('model-1', '/model.glb');
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1]), 2));
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    const group = new THREE.Group();
    group.add(mesh);
    model.modelLoader = group;

    const originalData = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
    const resultData = new Uint8ClampedArray([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 0, 255]);

    class WorkerErrorMock {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      postMessage = vi.fn(() => {
        this.onerror?.(new ErrorEvent('error', { message: 'worker failed' }));
      });
      terminate = vi.fn();
    }
    const manager = new TextureManager(() => new WorkerErrorMock() as unknown as Worker);
    const center = internals(manager).findMaskCenterOn3DSurface(model, originalData, resultData, 2, 2);
    expect(center).not.toBe(undefined);

    const mainTexture = new THREE.Texture();
    const maskTexture = new THREE.Texture();
    mainTexture.image = { width: 1, height: 1 } as never;
    maskTexture.image = { width: 1, height: 1 } as never;
    model.setMainTexture('/textures/main.png', mainTexture);
    model.addOtherTexture('mask-err', maskTexture);

    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName === 'canvas') {
        const nextCanvas = originalCreateElement('canvas');
        Object.defineProperty(nextCanvas, 'getContext', {
          value: () => ({
            drawImage: vi.fn(),
            getImageData: () => ({ data: Uint8ClampedArray.from([0, 0, 0, 255]) }),
            putImageData: vi.fn(),
          }),
          configurable: true,
        });
        return nextCanvas;
      }
      return originalCreateElement(tagName);
    }) as typeof document.createElement);

    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(manager.applyMaskToMainTexture(model, 'mask-err', '#00ff00', vi.fn())).rejects.toBeInstanceOf(
      ErrorEvent,
    );
    expect(error).toHaveBeenCalledWith('Worker error:', expect.any(ErrorEvent));
  });
  it('a mask worker that never answers times out, is terminated, reports an error and does not block the next one', async () => {
    const model = new Model('model-1', '/model.glb');
    const mainTexture = new THREE.Texture();
    const maskTexture = new THREE.Texture();
    mainTexture.image = { width: 1, height: 1 } as never;
    maskTexture.image = { width: 1, height: 1 } as never;
    model.setMainTexture('/textures/main.png', mainTexture);
    model.addOtherTexture('mask', maskTexture);
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName !== 'canvas') return originalCreateElement(tagName);
      const canvas = originalCreateElement('canvas');
      Object.defineProperty(canvas, 'getContext', {
        value: () => ({
          drawImage: vi.fn(),
          getImageData: () => ({ data: Uint8ClampedArray.from([0, 0, 0, 255]) }),
          putImageData: vi.fn(),
        }),
      });
      return canvas;
    }) as typeof document.createElement);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const workers: Array<{ terminate: ReturnType<typeof vi.fn>; answers: boolean }> = [];
    class WorkerMock {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      terminate = vi.fn();
      answers = workers.length > 0; // the first one hangs
      constructor() {
        workers.push(this);
      }
      postMessage = vi.fn((payload: { mainData: ArrayBuffer }) => {
        if (this.answers) this.onmessage?.({ data: { mainData: payload.mainData } } as MessageEvent);
      });
    }
    const manager = new TextureManager(() => new WorkerMock() as unknown as Worker, 30);

    await expect(manager.applyMaskToMainTexture(model, 'mask', '#ff0000', vi.fn())).rejects.toThrow(/timed out/);
    expect(workers[0]!.terminate).toHaveBeenCalled();

    const next = await manager.applyMaskToMainTexture(model, 'mask', '#ff0000', vi.fn());
    expect(workers).toHaveLength(2);
    expect(next?.lastSelectedTextureId).toBe('mask');
  });
});
