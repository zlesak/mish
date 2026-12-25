import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TextureManager } from '../../src/scene/TextureManager';
import { Model } from '../../src/scene/Model';

// Ported from the old core/TextureManager.test.ts (8 tests). Textures are now downloaded with fetch (R16) instead of
// THREE.FileLoader, and the worker is injected instead of stubbing the global Worker.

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
    const existing = new THREE.Texture();
    existing.userData['url'] = '/textures/existing.png';
    model.addOtherTexture('existing', existing);
    model.addOtherTexture('second', new THREE.Texture());

    const loadTexture = vi.spyOn(manager, 'loadTextureWithAuth');
    await manager.addOtherTexture('/textures/existing.png', 'existing', model, {});

    expect(loadTexture).not.toHaveBeenCalled();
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

  it('does not report a damaged mask texture a second time when its area is chosen (#677)', async () => {
    const manager = new TextureManager();
    const model = new Model('model-1', '/model.glb');
    model.setMainTexture('/textures/main.png', new THREE.Texture());
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(manager, 'loadTextureWithAuth').mockRejectedValue(new Error('damaged'));

    await expect(manager.addOtherTexture('/textures/mask.png', 'broken', model, {})).rejects.toThrow('damaged');

    expect(await manager.applyMaskToMainTexture(model, 'broken', '#ff0000', vi.fn())).toBeNull();
    expect(error).not.toHaveBeenCalled();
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

  it('#295 a quiet manager (the host handles failures) logs a failed texture download at debug level only', async () => {
    const manager = new TextureManager();
    manager.quiet = true;
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 404, statusText: 'Not Found' })),
    );
    await expect(manager.loadTextureWithAuth('/textures/fail.png', {})).rejects.toThrow('404');
    expect(error).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith('Error loading texture:', expect.any(Error));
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

    const renderFn = vi.fn();
    const result = await manager.applyMaskToMainTexture(model, 'mask-1', '#ff0000', renderFn, 0.25);

    expect(result?.lastSelectedTextureId).toBe('mask-1');
    expect(result?.focus).toBeNull(); // no view given: no focus asked for
    expect(renderFn).toHaveBeenCalledTimes(1);
  });

  it('handles the worker onerror branch', async () => {
    const model = new Model('model-1', '/model.glb');

    class WorkerErrorMock {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      postMessage = vi.fn(() => {
        this.onerror?.(new ErrorEvent('error', { message: 'worker failed' }));
      });
      terminate = vi.fn();
    }
    const manager = new TextureManager(() => new WorkerErrorMock() as unknown as Worker);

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

// #251 (user's comment): on the seeded sphere the areas texture is 64 × 64 bands and the main texture 128 × 128
// (scripts/seed/synthetic.ts). The mask was drawn unscaled onto a canvas of the main texture's size, so it covered
// only the top-left quarter: "Horní pól" lit half of the upper pole with a straight edge across. A small software
// canvas (nearest-neighbour drawImage, as the browser does with smoothing off) runs the real mask code.
describe('#251 mask of another size than the main texture', () => {
  type Pixels = { width: number; height: number; data: Uint8ClampedArray };
  const image = (width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Pixels => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) data.set([...pixel(x, y), 255], (y * width + x) * 4);
    return { width, height, data };
  };
  const BANDS: [number, number, number][] = [
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
  ];
  /** The seed's areas texture: three horizontal bands (upper pole, equator, lower pole). */
  const bands = (size: number) => image(size, size, (_x, y) => BANDS[Math.min(2, Math.floor((y / size) * 3))]!);
  const grey = (size: number) => image(size, size, () => [100, 100, 100]);

  /** A 2D canvas over a pixel buffer; records whether a scaled draw had smoothing on (it would blend area colours). */
  function softwareCanvas(smoothedScaledDraws: string[]) {
    const canvas = { width: 0, height: 0, buffer: null as Uint8ClampedArray | null, getContext: () => ctx };
    const pixels = () => (canvas.buffer ??= new Uint8ClampedArray(canvas.width * canvas.height * 4));
    const ctx = {
      imageSmoothingEnabled: true,
      drawImage(img: Pixels, dx: number, dy: number, dw = img.width, dh = img.height) {
        if ((dw !== img.width || dh !== img.height) && ctx.imageSmoothingEnabled) smoothedScaledDraws.push('scaled');
        const out = pixels();
        for (let y = 0; y < dh; y++)
          for (let x = 0; x < dw; x++) {
            const tx = dx + x;
            const ty = dy + y;
            if (tx >= canvas.width || ty >= canvas.height) continue;
            const sx = Math.floor((x * img.width) / dw);
            const sy = Math.floor((y * img.height) / dh);
            out.set(
              img.data.subarray((sy * img.width + sx) * 4, (sy * img.width + sx) * 4 + 4),
              (ty * canvas.width + tx) * 4,
            );
          }
      },
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: pixels().slice(0, w * h * 4) }),
      putImageData(imageData: { data: Uint8ClampedArray }) {
        pixels().set(imageData.data);
      },
    };
    return canvas;
  }

  async function highlight(main: Pixels | null, mask: Pixels, correct = false, base: 'main' | 'shown' = 'main') {
    const smoothed: string[] = [];
    const canvases: ReturnType<typeof softwareCanvas>[] = [];
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName !== 'canvas') return originalCreateElement(tagName);
      const canvas = softwareCanvas(smoothed);
      canvases.push(canvas);
      return canvas as unknown as HTMLCanvasElement;
    }) as typeof document.createElement);
    const { handleMaskMessage } = await import('../../src/scene/textureMask');
    let lastRequest: { width: number; height: number; correctPixels: number } | null = null;
    class WorkerMock {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      postMessage = vi.fn((payload: Parameters<typeof handleMaskMessage>[0]) => {
        lastRequest = { width: payload.width, height: payload.height, correctPixels: 0 };
        if (payload.correct) {
          const m = new Uint8ClampedArray(payload.correct.maskData);
          for (let p = 0; p < m.length; p += 4)
            if (m[p] === 0 && m[p + 1] === 255 && m[p + 2] === 0) lastRequest.correctPixels++;
        }
        this.onmessage?.({ data: handleMaskMessage(payload).response } as MessageEvent);
      });
      terminate = vi.fn();
    }
    const model = new Model('koule', '/koule.obj');
    const mainTexture = new THREE.Texture();
    const maskTexture = new THREE.Texture();
    mainTexture.image = main as never;
    maskTexture.image = mask as never;
    if (main) model.setMainTexture('/koule.png', mainTexture);
    model.addOtherTexture('oblasti', maskTexture);
    vi.spyOn(model, 'applyTexture').mockImplementation(() => undefined);
    const manager = new TextureManager(() => new WorkerMock() as unknown as Worker);
    await manager.applyMaskToMainTexture(
      model,
      'oblasti',
      '#ff0000',
      vi.fn(),
      0.5,
      correct ? { textureId: 'oblasti', color: '#00ff00' } : null,
      base,
    );
    const result = canvases[0]!.buffer!;
    if (!main) return { result, smoothed, request: lastRequest! };
    let changed = 0;
    let changedLeft = 0;
    let changedRight = 0;
    for (let i = 0; i < main.width * main.height; i++) {
      if (result[i * 4] !== main.data[i * 4] || result[i * 4 + 2] !== main.data[i * 4 + 2]) {
        changed++;
        if (i % main.width < main.width / 2) changedLeft++;
        else changedRight++;
      }
    }
    return { result, changed, changedLeft, changedRight, smoothed, request: lastRequest! };
  }

  it('a 64 × 64 areas mask over a 128 × 128 main texture lights the whole upper band, edge to edge', async () => {
    const { changed, changedLeft, changedRight, smoothed } = await highlight(grey(128), bands(64));
    // Upper band of the mask = rows 0–21 of 64 → rows 0–43 of 128 (nearest neighbour), across the full width.
    const expected = 128 * Math.ceil((22 * 128) / 64);
    expect(changed).toBe(expected);
    expect(changedLeft).toBe(changedRight);
    expect(smoothed).toEqual([]); // nearest neighbour: no blended colours at the band edges
  });

  it('the same coverage with the mask larger than the main texture (scaled down)', async () => {
    const { changed, changedLeft, changedRight } = await highlight(grey(64), bands(256));
    expect(changed).toBe(64 * Math.round(64 / 3 + 0.5));
    expect(changedLeft).toBe(changedRight);
  });

  it('quiz (base "shown"): drawn on the areas texture itself, no main texture needed; the selection kept, the rest dimmed', async () => {
    const { result } = await highlight(null, bands(64), false, 'shown');
    expect(result.length).toBe(64 * 64 * 4);
    expect(Array.from(result.slice(0, 4))).toEqual([255, 0, 0, 255]); // upper pole selected: unchanged
    const middle = (40 * 64 + 10) * 4;
    expect(Array.from(result.slice(middle, middle + 4))).toEqual([0, 128, 0, 255]); // equator dimmed by 0.5
  });

  it('the correct-area outline reads its mask at the main texture size too', async () => {
    const { request } = await highlight(grey(128), bands(64), true);
    expect(request.width).toBe(128);
    // Middle band of the mask (rows 22–42 of 64) → rows 44–85 of 128, full width.
    expect(request.correctPixels).toBe(128 * (86 - 44));
  });
});

// #268: the camera focus of a highlighted area is computed in the same worker as the highlight, from every visible
// mesh of the model; the highlight is shown first, a failed focus never fails the highlight.
describe('#268 area focus through the mask worker', () => {
  const VIEW = { fovY: Math.PI / 4, aspect: 1, minDistance: 0.01, maxDistance: 100 };
  const size = 4;
  const fill = (rgba: number[]) => Uint8ClampedArray.from({ length: size * size * 4 }, (_v, i) => rgba[i % 4]!);

  /** Canvases whose 2D context returns grey (main) then all-red (mask) pixels. */
  function canvases() {
    const originalCreateElement = document.createElement.bind(document);
    const data = [fill([100, 100, 100, 255]), fill([255, 0, 0, 255])];
    let n = 0;
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName !== 'canvas') return originalCreateElement(tagName);
      const pixels = data[Math.min(n++, data.length - 1)]!;
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn(), putImageData: vi.fn(), getImageData: () => ({ data: pixels }) }),
      } as unknown as HTMLCanvasElement;
    }) as typeof document.createElement);
  }

  const quad = (uv = true) => {
    const geometry = new THREE.PlaneGeometry(1, 1, 2, 2);
    if (!uv) geometry.deleteAttribute('uv');
    return geometry;
  };

  function texturedModel(root: THREE.Object3D) {
    const model = new Model('m', '/m.glb');
    const main = new THREE.Texture();
    const mask = new THREE.Texture();
    main.image = { width: size, height: size } as never;
    mask.image = { width: size, height: size } as never;
    model.setMainTexture('/main.png', main);
    model.addOtherTexture('oblasti', mask);
    model.modelLoader = root;
    return model;
  }

  type Payload = import('../../src/scene/textureMask').MaskRequest;
  /** A worker that answers the highlight at once and the focus only when told (`answerFocus`), or never. */
  function controlledWorker() {
    const state = {
      payload: null as Payload | null,
      worker: null as null | { onmessage: ((e: MessageEvent) => void) | null; terminate: ReturnType<typeof vi.fn> },
      async answerFocus(answer?: unknown) {
        const { handleFocusMessage } = await import('../../src/scene/areaMessages');
        state.worker!.onmessage?.({ data: answer ?? handleFocusMessage(state.payload!) } as MessageEvent);
      },
    };
    class WorkerMock {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      terminate = vi.fn();
      constructor() {
        state.worker = this;
      }
      postMessage = vi.fn((payload: Payload) => {
        state.payload = payload;
        this.onmessage?.({ data: { mainData: payload.mainData } } as MessageEvent);
      });
    }
    return { state, start: () => new WorkerMock() as unknown as Worker };
  }

  it('sends every visible mesh with its world matrix and the UV sampling; the highlight shows before the focus', async () => {
    canvases();
    const root = new THREE.Group();
    const withArea = new THREE.Mesh(quad(), new THREE.MeshBasicMaterial());
    withArea.name = 'oblast';
    withArea.position.set(5, 0, 0);
    const hidden = new THREE.Mesh(quad(), new THREE.MeshBasicMaterial());
    hidden.visible = false;
    const noUv = new THREE.Mesh(quad(false), new THREE.MeshBasicMaterial());
    noUv.name = 'kost';
    noUv.position.set(0, 0, -3);
    root.add(withArea, hidden, noUv);
    const model = texturedModel(root);
    const applyTexture = vi.spyOn(model, 'applyTexture').mockImplementation(() => undefined);
    const { state, start } = controlledWorker();
    const manager = new TextureManager(start);
    const renderFn = vi.fn();

    const pending = manager.applyMaskToMainTexture(model, 'oblasti', '#ff0000', renderFn, 0.5, null, 'main', VIEW);
    await vi.waitFor(() => expect(renderFn).toHaveBeenCalledTimes(1));
    expect(applyTexture).toHaveBeenCalledTimes(1); // the highlight is on screen, the focus still being computed
    const focusRequest = state.payload!.focus!;
    expect(focusRequest.meshes.map((m) => m.name)).toEqual(['oblast', 'kost']);
    expect(focusRequest.meshes[0]!.matrix![12]).toBe(5);
    expect(focusRequest.meshes[1]!.uvs).toBeNull();
    expect(focusRequest.sampling).toEqual({ flipY: true, wrapU: false, wrapV: false });
    expect(focusRequest.view).toEqual(VIEW);

    // DEVCR-268 m1: the highlight operation is over before the focus – the next area's highlight never waits for it.
    const result = await pending;
    expect(result?.focus).toBeInstanceOf(Promise);
    expect(state.worker!.terminate).not.toHaveBeenCalled();
    await state.answerFocus();
    const focus = await result?.focus;
    expect(focus?.target[0]).toBeCloseTo(5, 5);
    expect(focus?.normal).toEqual([0, 0, 1]);
    expect(state.worker!.terminate).toHaveBeenCalled();
  });

  it('a result also asks where the correct area is, with or without an answer; a running attempt asks only about the answer', async () => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(quad(), new THREE.MeshBasicMaterial()));
    const model = texturedModel(root);
    vi.spyOn(model, 'applyTexture').mockImplementation(() => undefined);
    const correct = { textureId: 'oblasti', color: '#ff0000' };
    const run = async (selected: string | null, right: typeof correct | null) => {
      const { state, start } = controlledWorker();
      canvases();
      const manager = new TextureManager(start);
      const result = await manager.applyMaskToMainTexture(
        model,
        'oblasti',
        selected,
        vi.fn(),
        0.5,
        right,
        'shown',
        VIEW,
      );
      await state.answerFocus();
      return { selected: await result?.focus, correct: await result?.correctFocus };
    };

    // The mask is red everywhere: a green selection has no triangle, the red correct area has all of them.
    const answered = await run('#00ff00', correct);
    expect(answered.selected).toBeNull();
    expect(answered.correct?.normal).toEqual([0, 0, 1]);
    expect((await run(null, correct)).correct?.normal).toEqual([0, 0, 1]);
    const running = await run('#ff0000', null);
    expect(running.selected?.normal).toEqual([0, 0, 1]);
    expect(running.correct).toBeUndefined();
  });

  it('a new highlight cancels the pending focus of the previous one: its worker ends, it resolves to null', async () => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(quad(), new THREE.MeshBasicMaterial()));
    const model = texturedModel(root);
    vi.spyOn(model, 'applyTexture').mockImplementation(() => undefined);
    const first = controlledWorker();
    const manager = new TextureManager(first.start);
    canvases();
    const a = await manager.applyMaskToMainTexture(model, 'oblasti', '#ff0000', vi.fn(), 0.5, null, 'main', VIEW);

    const second = controlledWorker();
    (manager as unknown as { startWorker: () => Worker }).startWorker = second.start;
    canvases();
    const b = await manager.applyMaskToMainTexture(model, 'oblasti', '#ff0000', vi.fn(), 0.5, null, 'main', VIEW);
    expect(await a?.focus).toBeNull();
    expect(first.state.worker!.terminate).toHaveBeenCalled();
    expect(second.state.worker!.terminate).not.toHaveBeenCalled();
    await second.state.answerFocus();
    expect((await b?.focus)?.normal).toEqual([0, 0, 1]);
  });

  it('cancelPendingFocus (the scene left the area: another model, cleared) ends the worker; the focus is null', async () => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(quad(), new THREE.MeshBasicMaterial()));
    const model = texturedModel(root);
    vi.spyOn(model, 'applyTexture').mockImplementation(() => undefined);
    const { state, start } = controlledWorker();
    const manager = new TextureManager(start);
    canvases();
    const result = await manager.applyMaskToMainTexture(model, 'oblasti', '#ff0000', vi.fn(), 0.5, null, 'main', VIEW);
    manager.cancelPendingFocus();
    expect(await result?.focus).toBeNull();
    expect(state.worker!.terminate).toHaveBeenCalled();
    manager.cancelPendingFocus(); // nothing pending: no-op
  });

  it('the scene signal (dispose) stops a pending focus: worker terminated, no focus (DEVCR-268 m2)', async () => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(quad(), new THREE.MeshBasicMaterial()));
    const model = texturedModel(root);
    vi.spyOn(model, 'applyTexture').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { state, start } = controlledWorker();
    const scene = new AbortController();
    canvases();
    const result = await new TextureManager(start).applyMaskToMainTexture(
      model,
      'oblasti',
      '#ff0000',
      vi.fn(),
      0.5,
      null,
      'main',
      VIEW,
      scene.signal,
    );
    scene.abort();
    expect(await result?.focus).toBeNull();
    expect(state.worker!.terminate).toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled(); // a cancel is not a failure
  });

  it('a focus that fails or never comes leaves the highlight and no focus (the camera stays)', async () => {
    canvases();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const root = new THREE.Group();
    root.add(new THREE.Mesh(quad(), new THREE.MeshBasicMaterial()));
    const model = texturedModel(root);
    vi.spyOn(model, 'applyTexture').mockImplementation(() => undefined);

    const silent = controlledWorker();
    const late = await new TextureManager(silent.start, 30).applyMaskToMainTexture(
      model,
      'oblasti',
      '#ff0000',
      vi.fn(),
      0.5,
      null,
      'main',
      VIEW,
    );
    expect(await late?.focus).toBeNull();
    expect(silent.state.worker!.terminate).toHaveBeenCalled();

    canvases();
    const failing = controlledWorker();
    const pending = new TextureManager(failing.start).applyMaskToMainTexture(
      model,
      'oblasti',
      '#ff0000',
      vi.fn(),
      0.5,
      null,
      'main',
      VIEW,
    );
    const failed = await pending;
    await failing.state.answerFocus({ focusError: 'boom' });
    expect(await failed?.focus).toBeNull();
    expect(warn).toHaveBeenCalledWith('Area focus failed:', 'boom');
  });

  it('asks for a focus for a selected or a correct area with a view – also on a quiz texture (base "shown")', async () => {
    const root = new THREE.Group();
    root.add(new THREE.Mesh(quad(), new THREE.MeshBasicMaterial()));
    const model = texturedModel(root);
    vi.spyOn(model, 'applyTexture').mockImplementation(() => undefined);
    const run = async (color: string | null, view: typeof VIEW | null, base: 'main' | 'shown' = 'main') => {
      canvases();
      const { state, start } = controlledWorker();
      const pending = new TextureManager(start, 50).applyMaskToMainTexture(
        model,
        'oblasti',
        color,
        vi.fn(),
        0.5,
        color ? null : { textureId: 'oblasti', color: '#ff0000' },
        base,
        view,
      );
      const result = await pending;
      const asked = !!state.payload!.focus;
      if (asked) await state.answerFocus();
      await result?.focus;
      return asked;
    };
    expect(await run('#ff0000', VIEW)).toBe(true);
    expect(await run('#ff0000', VIEW, 'shown')).toBe(true);
    expect(await run('#ff0000', null)).toBe(false);
    expect(await run(null, VIEW)).toBe(true); // only the correct area outlined: a result without an answer
  });

  it('reads quantised positions through the accessors, once per geometry', async () => {
    const geometry = new THREE.BufferGeometry();
    // Normalised int16 positions, as meshopt/KHR_mesh_quantization deliver them: 16384 → 0.5.
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(Int16Array.from([0, 0, 0, 16384, 0, 0, 0, 16384, 0]), 3, true),
    );
    geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1]), 2));
    const root = new THREE.Group();
    root.add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial()));
    const model = texturedModel(root);
    vi.spyOn(model, 'applyTexture').mockImplementation(() => undefined);
    const getX = vi.spyOn(geometry.attributes['position']!, 'getX');
    const manager = new TextureManager(controlledWorker().start, 20);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const payloads: Payload[] = [];
    for (let i = 0; i < 2; i++) {
      canvases();
      const { state, start } = controlledWorker();
      (manager as unknown as { startWorker: () => Worker }).startWorker = start;
      await manager.applyMaskToMainTexture(model, 'oblasti', '#ff0000', vi.fn(), 0.5, null, 'main', VIEW);
      payloads.push(state.payload!);
    }
    expect(Array.from(payloads[0]!.focus!.meshes[0]!.positions)).toEqual([
      0,
      0,
      0,
      expect.closeTo(0.5, 4),
      0,
      0,
      0,
      expect.closeTo(0.5, 4),
      0,
    ]);
    expect(getX).toHaveBeenCalledTimes(3); // three vertices, read for the first highlight only
  });
});

// #286 area callouts: the anchors of a texture's areas come from a worker of their own, once per model and texture.
describe('#286 area anchors through the worker', () => {
  const size = 4;
  const RED = { r: 255, g: 0, b: 0 };
  type Anchors = import('../../src/scene/areaMessages').AnchorsRequest;

  function maskCanvas() {
    const originalCreateElement = document.createElement.bind(document);
    const red = Uint8ClampedArray.from({ length: size * size * 4 }, (_v, i) => [255, 0, 0, 255][i % 4]!);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName !== 'canvas') return originalCreateElement(tagName);
      return {
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn(), getImageData: () => ({ data: red.slice() }) }),
      } as unknown as HTMLCanvasElement;
    }) as typeof document.createElement);
  }

  function modelWithMask() {
    const model = new Model('m', '/m.glb');
    const mask = new THREE.Texture();
    mask.image = { width: size, height: size } as never;
    model.addOtherTexture('oblasti', mask);
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 2, 2), new THREE.MeshBasicMaterial()));
    model.modelLoader = root;
    return model;
  }

  /** A worker that answers an anchors request with the real handler, immediately or when told. */
  function anchorWorker(answerAtOnce = true) {
    const state = {
      requests: [] as Anchors[],
      transfers: [] as Transferable[][],
      started: 0,
      workers: [] as { terminate: ReturnType<typeof vi.fn>; onmessage: ((event: MessageEvent) => void) | null }[],
    };
    class WorkerMock {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      terminate = vi.fn();
      constructor() {
        state.started++;
        state.workers.push(this);
      }
      postMessage = vi.fn(async (request: Anchors, transfer: Transferable[] = []) => {
        state.requests.push(request);
        state.transfers.push(transfer);
        if (!answerAtOnce) return;
        const { handleAnchorsMessage } = await import('../../src/scene/areaMessages');
        this.onmessage?.({ data: handleAnchorsMessage(request) } as MessageEvent);
      });
    }
    return { state, start: () => new WorkerMock() as unknown as Worker };
  }

  const areas = [{ key: 'oblasti|#ff0000', color: RED }];

  it('asks the worker once per model and texture: meshes, the mask pixels, the UV sampling and the areas; then it is cached', async () => {
    maskCanvas();
    const model = modelWithMask();
    const { state, start } = anchorWorker();
    const manager = new TextureManager(start);

    const first = await manager.computeAreaAnchors(model, 'oblasti', areas);
    expect(first).toHaveLength(1);
    expect(first![0]).toMatchObject({ key: 'oblasti|#ff0000' });
    expect(first![0]!.normal[2]).toBeGreaterThan(0.99);
    expect(state.requests).toHaveLength(1);
    const request = state.requests[0]!;
    expect(request.kind).toBe('anchors');
    expect(request.meshes).toHaveLength(1);
    expect(request.meshes[0]!.matrix).toHaveLength(16);
    expect(request.areas).toEqual([{ key: 'oblasti|#ff0000', color: RED }]);
    expect(request.width).toBe(size);
    expect(new Uint8ClampedArray(request.maskData)).toHaveLength(size * size * 4);
    expect(request.sampling).toEqual(model.uvSampling());
    expect(state.workers[0]!.terminate).toHaveBeenCalled();

    // #453: each anchor knows its texture, and the texture's area-index image (from the same answer) is kept with them.
    expect(first!.map((a) => a.texture)).toEqual(['oblasti']);
    const index = manager.areaIndex(model, 'oblasti')!;
    expect(index).toMatchObject({ width: size, height: size, channels: 1, keys: ['oblasti|#ff0000'] });
    expect(index.data).toHaveLength(size * size);
    expect(manager.areaIndex(model, 'druha')).toBeNull();

    // Again: from the cache, no new worker. Other areas of the same texture: computed anew.
    expect(await manager.computeAreaAnchors(model, 'oblasti', areas)).toBe(first);
    expect(state.started).toBe(1);
    await manager.computeAreaAnchors(model, 'oblasti', [
      ...areas,
      { key: 'oblasti|#00ff00', color: { r: 0, g: 255, b: 0 } },
    ]);
    expect(state.started).toBe(2);
    // Another model object (a new version) has its own anchors.
    await manager.computeAreaAnchors(modelWithMask(), 'oblasti', areas);
    expect(state.started).toBe(3);
  });

  it('cancelling (another texture or model, leaving) terminates the worker, resolves to null and caches nothing', async () => {
    maskCanvas();
    const model = modelWithMask();
    const { state, start } = anchorWorker(false);
    const manager = new TextureManager(start);
    const abort = new AbortController();
    const pending = manager.computeAreaAnchors(model, 'oblasti', areas, abort.signal);
    await vi.waitFor(() => expect(state.requests).toHaveLength(1));
    abort.abort();
    expect(await pending).toBeNull();
    expect(state.workers[0]!.terminate).toHaveBeenCalled();

    const again = anchorWorker();
    (manager as unknown as { startWorker: () => Worker }).startWorker = again.start;
    expect(await manager.computeAreaAnchors(model, 'oblasti', areas)).toHaveLength(1);
    // Already aborted before it starts: no worker at all.
    const spent = new AbortController();
    spent.abort();
    const other = modelWithMask();
    expect(await manager.computeAreaAnchors(other, 'oblasti', areas, spent.signal)).toBeNull();
    expect(again.state.started).toBe(1);
  });

  it('transfers the mesh buffers instead of copying them, and has them back (cache restored) with the answer', async () => {
    maskCanvas();
    const model = modelWithMask();
    const geometry = (model.modelLoader!.children[0] as THREE.Mesh).geometry;
    const { state, start } = anchorWorker();
    const manager = new TextureManager(start);
    const store = (manager as unknown as { geometryData: WeakMap<object, { positions: Float32Array }> }).geometryData;
    await manager.computeAreaAnchors(model, 'oblasti', areas);
    const mesh = state.requests[0]!.meshes[0]!;
    // The request lists the mask buffer and every distinct mesh buffer in the transfer list.
    expect(state.transfers[0]).toEqual(
      expect.arrayContaining([
        state.requests[0]!.maskData,
        mesh.positions.buffer,
        mesh.index!.buffer,
        mesh.uvs!.buffer,
      ]),
    );
    expect(new Set(state.transfers[0]).size).toBe(state.transfers[0]!.length);
    // The arrays that came back are the geometry's cached arrays again: the next highlight does not read it anew.
    expect(store.get(geometry)?.positions).toBe(mesh.positions);
  });

  it('the textures of one model are computed one after another, not by parallel workers (a chapter asks for all at once)', async () => {
    maskCanvas();
    const model = modelWithMask();
    const second = new THREE.Texture();
    second.image = { width: size, height: size } as never;
    model.addOtherTexture('druha', second);
    const { state, start } = anchorWorker(false);
    const manager = new TextureManager(start);
    const first = manager.computeAreaAnchors(model, 'oblasti', areas);
    const next = manager.computeAreaAnchors(model, 'druha', areas);
    await vi.waitFor(() => expect(state.requests).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.started).toBe(1);
    const { handleAnchorsMessage } = await import('../../src/scene/areaMessages');
    state.workers[0]!.onmessage?.({ data: handleAnchorsMessage(state.requests[0]!) } as MessageEvent);
    expect(await first).toHaveLength(1);
    await vi.waitFor(() => expect(state.requests).toHaveLength(2));
    expect(state.started).toBe(2);
    state.workers[1]!.onmessage?.({ data: handleAnchorsMessage(state.requests[1]!) } as MessageEvent);
    expect(await next).toHaveLength(1);
  });

  it('a failure while reading the pixels or the meshes is a warning and null, never a rejection', async () => {
    const model = modelWithMask();
    const { state, start } = anchorWorker();
    vi.spyOn(document, 'createElement').mockImplementation((() => {
      throw new Error('no canvas');
    }) as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const manager = new TextureManager(start);
    await expect(manager.computeAreaAnchors(model, 'oblasti', areas)).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith('Area callouts failed:', expect.any(Error));
    expect(state.started).toBe(0);
  });

  it('a new file under the same texture id has its own anchors and area-index image (#787)', async () => {
    maskCanvas();
    const { state, start } = anchorWorker();
    const manager = new TextureManager(start);
    const model = modelWithMask();
    const first = await manager.computeAreaAnchors(model, 'oblasti', areas);

    model.removeOtherTexture('oblasti');
    expect(manager.areaIndex(model, 'oblasti')).toBeNull();
    model.addOtherTexture('oblasti', new THREE.Texture({ width: size, height: size } as never));
    expect(manager.areaIndex(model, 'oblasti')).toBeNull();
    expect(await manager.computeAreaAnchors(model, 'oblasti', areas)).not.toBe(first);
    expect(state.requests).toHaveLength(2);
  });

  it('null where there is nothing to anchor on: no texture, no mesh yet; a failing worker is a warning, not an error', async () => {
    maskCanvas();
    const { state, start } = anchorWorker();
    const manager = new TextureManager(start);
    const model = modelWithMask();
    expect(await manager.computeAreaAnchors(model, 'missing', areas)).toBeNull();
    const noMesh = new Model('n', '/n.glb');
    const mask = new THREE.Texture();
    mask.image = { width: size, height: size } as never;
    noMesh.addOtherTexture('oblasti', mask);
    expect(await manager.computeAreaAnchors(noMesh, 'oblasti', areas)).toBeNull();
    expect(state.started).toBe(0);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    class Failing {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      terminate = vi.fn();
      postMessage = vi.fn(() => this.onmessage?.({ data: { anchorsError: 'boom' } } as MessageEvent));
    }
    const failing = new TextureManager(() => new Failing() as unknown as Worker);
    expect(await failing.computeAreaAnchors(model, 'oblasti', areas)).toBeNull();
    expect(warn).toHaveBeenCalledWith('Area callouts failed:', 'boom');
  });

  it('stops a highlight at once when the signal aborts, and leaves no listener on it (#577)', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      putImageData: vi.fn(),
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    } as never);
    const model = new Model('model-1', '/model.glb');
    const main = new THREE.Texture();
    const mask = new THREE.Texture();
    main.image = { width: 1, height: 1 } as never;
    mask.image = { width: 1, height: 1 } as never;
    model.setMainTexture('/textures/main.png', main);
    model.addOtherTexture('mask-1', mask);
    const worker = {
      onmessage: null as ((event: MessageEvent) => void) | null,
      onerror: null,
      answers: false,
      postMessage(payload: { mainData: ArrayBuffer }) {
        if (this.answers) this.onmessage?.({ data: { mainData: payload.mainData } } as MessageEvent);
      },
      terminate: vi.fn(),
    };
    const start = vi.fn(() => worker as unknown as Worker);
    const manager = new TextureManager(start);
    const scene = new AbortController();
    const added = vi.spyOn(scene.signal, 'addEventListener');
    const removed = vi.spyOn(scene.signal, 'removeEventListener');
    const highlight = () =>
      manager.applyMaskToMainTexture(model, 'mask-1', '#ff0000', vi.fn(), 0.5, null, 'main', null, scene.signal);

    worker.answers = true;
    await highlight();
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed.mock.calls[0]?.[1]).toBe(added.mock.calls[0]?.[1]);

    // Not answered: only the abort ends the wait, long before the worker's time limit (the test's own is shorter).
    worker.answers = false;
    const stopped = highlight();
    scene.abort();
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.terminate).toHaveBeenCalledTimes(2);

    await expect(highlight()).rejects.toMatchObject({ name: 'AbortError' });
    expect(start).toHaveBeenCalledTimes(2);
  });
});

it.each([
  [
    'main',
    (m: TextureManager, model: Model, signal: AbortSignal) => m.addMainTexture('/t.png', model, {}, undefined, signal),
  ],
  [
    'other',
    (m: TextureManager, model: Model, signal: AbortSignal) =>
      m.addOtherTexture('/t.png', 'a', model, {}, undefined, signal),
  ],
])('#805 a %s texture decoded after its load was given up is freed, not kept', async (_name, add) => {
  const manager = new TextureManager();
  const model = new Model('model-1', '/model.glb');
  const given = new AbortController();
  const texture = new THREE.Texture();
  const freed = vi.spyOn(texture, 'dispose');
  vi.spyOn(manager, 'loadTextureWithAuth').mockImplementation(async () => {
    given.abort();
    return texture;
  });

  // Aborted, not done: the host asks again.
  await expect(add(manager, model, given.signal)).rejects.toMatchObject({ name: 'AbortError' });

  expect(freed).toHaveBeenCalled();
  expect(model.loadedMainTexture).toBeNull();
  expect(model.otherTextures).toEqual([]);
});
