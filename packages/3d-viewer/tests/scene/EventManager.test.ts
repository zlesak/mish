import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLICK_DRAG_THRESHOLD_PX, EventManager } from '../../src/scene/EventManager';
import { Model } from '../../src/scene/Model';

// Ported from the old core/EventManager.test.ts (6 tests). The Vaadin `$server.onColorPicked` became the
// `onAreaPicked` callback; the debug overlay was dropped, its test keeps the texture-source fallback.

describe('EventManager', () => {
  const OriginalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.ResizeObserver = OriginalResizeObserver;
  });

  it('resizes canvas from parent dimensions and rerenders scene', () => {
    const parent = document.createElement('div');
    const element = document.createElement('canvas');
    parent.appendChild(element);
    document.body.appendChild(parent);

    Object.defineProperty(parent, 'clientWidth', { value: 320, configurable: true });
    Object.defineProperty(parent, 'clientHeight', { value: 180, configurable: true });
    Object.defineProperty(parent, 'getBoundingClientRect', {
      value: () => ({ width: 300, height: 160 }),
      configurable: true,
    });

    const camera = new THREE.PerspectiveCamera();
    const updateProjectionMatrix = vi.spyOn(camera, 'updateProjectionMatrix');
    const renderer = {
      setSize: vi.fn(),
      domElement: element,
    } as unknown as THREE.WebGLRenderer;
    const renderFn = vi.fn();
    const manager = new EventManager(camera, new THREE.Scene(), renderer, element);

    manager.createResizeHandler(renderFn)();

    expect(element.width).toBe(320);
    expect(element.height).toBe(180);
    expect(camera.aspect).toBeCloseTo(320 / 180);
    expect(updateProjectionMatrix).toHaveBeenCalledTimes(1);
    expect(renderer.setSize as unknown as ReturnType<typeof vi.fn>).toHaveBeenCalledWith(320, 180, false);
    expect(renderFn).toHaveBeenCalledTimes(1);
  });

  it('falls back to viewport dimensions and minimum height when parent is collapsed', () => {
    const parent = document.createElement('div');
    const element = document.createElement('canvas') as HTMLCanvasElement;
    parent.appendChild(element);

    Object.defineProperty(parent, 'clientWidth', { value: 0, configurable: true });
    Object.defineProperty(parent, 'clientHeight', { value: 0, configurable: true });
    Object.defineProperty(parent, 'getBoundingClientRect', {
      value: () => ({ width: 0, height: 0 }),
      configurable: true,
    });

    vi.stubGlobal('innerWidth', 640);
    vi.stubGlobal('innerHeight', 300);

    const camera = new THREE.PerspectiveCamera();
    const renderer = { setSize: vi.fn(), domElement: element } as unknown as THREE.WebGLRenderer;
    const manager = new EventManager(camera, new THREE.Scene(), renderer, element as never);

    manager.createResizeHandler(vi.fn())();

    expect(element.width).toBe(640);
    expect(element.height).toBe(200);
    expect(renderer.setSize as unknown as ReturnType<typeof vi.fn>).toHaveBeenCalledWith(640, 200, false);
    vi.unstubAllGlobals();
  });

  it('registers and disposes ResizeObserver when available', () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    class ResizeObserverMock {
      callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe = observe;
      disconnect = disconnect;
    }
    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;

    const parent = document.createElement('div');
    const element = document.createElement('canvas') as HTMLCanvasElement;
    parent.appendChild(element);
    const renderer = { domElement: element } as unknown as THREE.WebGLRenderer;
    const manager = new EventManager(new THREE.PerspectiveCamera(), new THREE.Scene(), renderer, element as never);
    const onResize = vi.fn();

    const observer = manager.registerResizeObserver(onResize);
    expect(observer).not.toBeNull();
    expect(observe).toHaveBeenCalledWith(parent);

    manager.dispose();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps the drawing buffer it writes out of the layout of the size it observes, stylesheet or not', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    const host = document.createElement('div');
    const element = document.createElement('canvas');
    host.append(element);
    const renderer = { domElement: element } as unknown as THREE.WebGLRenderer;
    const manager = new EventManager(new THREE.PerspectiveCamera(), new THREE.Scene(), renderer, element);

    manager.registerResizeObserver(vi.fn());

    expect(element.style.getPropertyValue('contain')).toBe('size');
  });

  it('samples clicked texture color and forwards it to the server', () => {
    const element = document.createElement('canvas');
    const onAreaPicked = vi.fn();

    const camera = new THREE.PerspectiveCamera();
    const scene = new THREE.Scene();
    const renderer = {
      domElement: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 100 }),
      },
    } as unknown as THREE.WebGLRenderer;
    const manager = new EventManager(camera, scene, renderer, element, onAreaPicked);
    const model = new Model('model-1', '/model.glb');
    const texture = new THREE.Texture();
    texture.image = { width: 2, height: 2 } as never;
    const material = new THREE.MeshStandardMaterial({ map: texture });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
    scene.add(mesh);

    vi.spyOn(THREE.Raycaster.prototype, 'setFromCamera').mockImplementation(() => undefined);
    vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockReturnValue([
      { uv: new THREE.Vector2(0.5, 0.5), object: mesh } as never,
    ]);

    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName === 'canvas') {
        return {
          width: 0,
          height: 0,
          style: {},
          getContext: () => ({
            imageSmoothingEnabled: false,
            drawImage: vi.fn(),
            getImageData: () => ({ data: Uint8ClampedArray.from([255, 170, 0, 255]) }),
          }),
        } as never;
      }
      return originalCreateElement(tagName);
    }) as typeof document.createElement);

    const handler = manager.createClickHandler(
      () => model,
      () => 'texture-1',
    );
    handler({ clientX: 60, clientY: 70 } as MouseEvent);

    expect(onAreaPicked).toHaveBeenCalledWith({
      modelId: 'model-1',
      textureId: 'texture-1',
      color: '#ffaa00',
      questionId: null,
      // AN-7 (R81): the UV of the hit, for the heatmap of area picks (analytics rounds it to 1/256).
      uv: [0.5, 0.5],
    });
  });

  it('registers and unregisters click handler on renderer canvas', () => {
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    const renderer = {
      domElement: {
        addEventListener,
        removeEventListener,
      },
    } as unknown as THREE.WebGLRenderer;

    const manager = new EventManager(
      new THREE.PerspectiveCamera(),
      new THREE.Scene(),
      renderer,
      document.createElement('canvas') as never,
    );

    manager.registerClickHandler(
      () => null,
      () => null,
    );
    expect(addEventListener).toHaveBeenCalledWith('click', expect.any(Function));

    manager.dispose();
    expect(removeEventListener).toHaveBeenCalledWith('click', expect.any(Function));
  });

  it('reads the colour from the texture source data when the texture has no image', () => {
    const element = document.createElement('canvas');
    const onAreaPicked = vi.fn();
    const camera = new THREE.PerspectiveCamera();
    const scene = new THREE.Scene();
    const renderer = {
      domElement: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 50, height: 50 }),
      },
    } as unknown as THREE.WebGLRenderer;
    const manager = new EventManager(camera, scene, renderer, element, onAreaPicked);
    const model = new Model('model-1', '/model.glb');
    const texture = { source: { data: { width: 600, height: 300 } } } as never;
    const material = { map: texture } as unknown as THREE.MeshStandardMaterial;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
    scene.add(mesh);

    vi.spyOn(THREE.Raycaster.prototype, 'setFromCamera').mockImplementation(() => undefined);
    vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockReturnValue([
      { uv: new THREE.Vector2(0.2, 0.8), object: mesh } as never,
    ]);

    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName === 'canvas') {
        const canvas = originalCreateElement('canvas') as HTMLCanvasElement;
        Object.defineProperty(canvas, 'getContext', {
          value: () => ({
            imageSmoothingEnabled: false,
            drawImage: vi.fn(),
            getImageData: () => ({ data: Uint8ClampedArray.from([0, 255, 0, 255]) }),
          }),
          configurable: true,
        });
        return canvas;
      }
      return originalCreateElement(tagName);
    }) as typeof document.createElement);

    const handler = manager.createClickHandler(
      () => model,
      () => 'texture-2',
    );
    handler({ clientX: 10, clientY: 10 } as MouseEvent);

    expect(onAreaPicked).toHaveBeenCalledWith({
      modelId: 'model-1',
      textureId: 'texture-2',
      color: '#00ff00',
      questionId: null,
      uv: [0.2, 0.8],
    });
  });

  describe('#242: a drag that rotates the model is not a click on an area', () => {
    /** A scene whose click would pick `#ffaa00` on texture-1, with the real canvas listening (registerClickHandler). */
    function pickingScene() {
      const canvas = document.createElement('canvas');
      Object.defineProperty(canvas, 'getBoundingClientRect', {
        value: () => ({ left: 0, top: 0, width: 100, height: 100 }),
        configurable: true,
      });
      const onAreaPicked = vi.fn();
      const scene = new THREE.Scene();
      const renderer = { domElement: canvas } as unknown as THREE.WebGLRenderer;
      const manager = new EventManager(new THREE.PerspectiveCamera(), scene, renderer, canvas, onAreaPicked);
      const texture = new THREE.Texture();
      texture.image = { width: 2, height: 2 } as never;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ map: texture }));
      scene.add(mesh);
      vi.spyOn(THREE.Raycaster.prototype, 'setFromCamera').mockImplementation(() => undefined);
      vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockReturnValue([
        { uv: new THREE.Vector2(0.5, 0.5), object: mesh } as never,
      ]);
      const originalCreateElement = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
        if (tagName === 'canvas')
          return {
            width: 0,
            height: 0,
            getContext: () => ({
              imageSmoothingEnabled: false,
              drawImage: vi.fn(),
              getImageData: () => ({ data: Uint8ClampedArray.from([255, 170, 0, 255]) }),
            }),
          } as never;
        return originalCreateElement(tagName);
      }) as typeof document.createElement);
      const model = new Model('model-1', '/model.glb');
      manager.registerClickHandler(
        () => model,
        () => 'texture-1',
      );
      const press = (x: number, y: number) =>
        canvas.dispatchEvent(new MouseEvent('pointerdown', { clientX: x, clientY: y, bubbles: true }));
      const click = (x: number, y: number) =>
        canvas.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true }));
      return { manager, onAreaPicked, press, click, canvas };
    }

    it('a click after dragging the pointer further than the threshold picks nothing', () => {
      const { onAreaPicked, press, click } = pickingScene();
      press(10, 10);
      click(10 + CLICK_DRAG_THRESHOLD_PX + 1, 10);
      expect(onAreaPicked).not.toHaveBeenCalled();
    });

    it('a click whose pointer moved at most the threshold (hand jitter) still picks the colour', () => {
      const { onAreaPicked, press, click } = pickingScene();
      press(10, 10);
      click(10 + CLICK_DRAG_THRESHOLD_PX, 10);
      expect(onAreaPicked).toHaveBeenCalledWith(expect.objectContaining({ textureId: 'texture-1', color: '#ffaa00' }));
    });

    it('the drag of one press does not swallow the next real click', () => {
      const { onAreaPicked, press, click } = pickingScene();
      press(10, 10);
      click(80, 80);
      press(50, 50);
      click(51, 50);
      expect(onAreaPicked).toHaveBeenCalledTimes(1);
    });

    it('dispose removes the pointerdown listener too', () => {
      const { manager, onAreaPicked, press, click, canvas } = pickingScene();
      const remove = vi.spyOn(canvas, 'removeEventListener');
      manager.dispose();
      expect(remove).toHaveBeenCalledWith('pointerdown', expect.any(Function));
      press(10, 10);
      click(10, 10);
      expect(onAreaPicked).not.toHaveBeenCalled();
    });
  });

  it('#251: picks the colour from the areas texture, not from the highlighted texture on screen', () => {
    const canvas = document.createElement('canvas');
    Object.defineProperty(canvas, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 100, height: 100 }),
      configurable: true,
    });
    const onAreaPicked = vi.fn();
    const scene = new THREE.Scene();
    const renderer = { domElement: canvas } as unknown as THREE.WebGLRenderer;
    const manager = new EventManager(new THREE.PerspectiveCamera(), scene, renderer, canvas, onAreaPicked);
    // On screen: the main texture with the highlight blended in (a canvas); the areas texture is the model's mask.
    const highlighted = { width: 4, height: 4, kind: 'highlighted' };
    const areasImage = { width: 2, height: 2, kind: 'areas' };
    const shown = new THREE.Texture();
    shown.image = highlighted as never;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ map: shown }));
    scene.add(mesh);
    const model = new Model('model-1', '/model.glb');
    const mask = new THREE.Texture();
    mask.image = areasImage as never;
    model.addOtherTexture('texture-1', mask);
    vi.spyOn(THREE.Raycaster.prototype, 'setFromCamera').mockImplementation(() => undefined);
    vi.spyOn(THREE.Raycaster.prototype, 'intersectObjects').mockReturnValue([
      { uv: new THREE.Vector2(0.5, 0.5), object: mesh } as never,
    ]);
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName !== 'canvas') return originalCreateElement(tagName);
      let drawn: { kind: string } | null = null;
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          imageSmoothingEnabled: false,
          drawImage: (img: { kind: string }) => {
            drawn = img;
          },
          getImageData: () => ({
            data: Uint8ClampedArray.from(drawn?.kind === 'areas' ? [0, 255, 0, 255] : [128, 200, 64, 255]),
          }),
        }),
      } as never;
    }) as typeof document.createElement);

    manager.createClickHandler(
      () => model,
      () => 'texture-1',
    )({ clientX: 50, clientY: 50 } as MouseEvent);

    expect(onAreaPicked).toHaveBeenCalledWith(expect.objectContaining({ textureId: 'texture-1', color: '#00ff00' }));
  });
  describe('#480: the main texture is shown and the host offers areas (the chapter reader)', () => {
    type Kind = 'main' | 'parts1' | 'parts2';
    /**
     * The main texture on screen (no areas texture shown yet, `lastSelectedTextureId` null), the model with two areas
     * textures. Each image reads its own colour under the pointer, so the test sees which texture a pick came from.
     */
    function readerScene(colors: Partial<Record<Kind, readonly [number, number, number]>> = {}) {
      const canvas = document.createElement('canvas');
      Object.defineProperty(canvas, 'getBoundingClientRect', {
        value: () => ({ left: 0, top: 0, width: 100, height: 100 }),
        configurable: true,
      });
      const onAreaPicked = vi.fn();
      const scene = new THREE.Scene();
      const renderer = { domElement: canvas } as unknown as THREE.WebGLRenderer;
      const manager = new EventManager(new THREE.PerspectiveCamera(), scene, renderer, canvas, onAreaPicked);
      const image = (kind: Kind) => {
        const texture = new THREE.Texture();
        texture.image = { width: 2, height: 2, kind } as never;
        return texture;
      };
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ map: image('main') }),
      );
      scene.add(mesh);
      const model = new Model('model-1', '/model.glb');
      model.addOtherTexture('parts1', image('parts1'));
      model.addOtherTexture('parts2', image('parts2'));
      vi.spyOn(THREE.Raycaster.prototype, 'setFromCamera').mockImplementation(() => undefined);
      const intersect = vi
        .spyOn(THREE.Raycaster.prototype, 'intersectObjects')
        .mockReturnValue([{ uv: new THREE.Vector2(0.5, 0.5), object: mesh } as never]);
      const read = { main: [10, 20, 30], parts1: [255, 0, 0], parts2: [0, 0, 255], ...colors };
      const drawn: Kind[] = [];
      /** Every read: the canvas size, the `drawImage` arguments after the image, the `getImageData` arguments. */
      const reads: { size: [number, number]; draw: number[]; get: number[] }[] = [];
      const originalCreateElement = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
        if (tagName !== 'canvas') return originalCreateElement(tagName);
        let kind: Kind | null = null;
        const target = { width: 0, height: 0 };
        return Object.assign(target, {
          getContext: () => ({
            imageSmoothingEnabled: false,
            drawImage: (img: { kind: Kind }, ...args: number[]) => {
              kind = img.kind;
              drawn.push(img.kind);
              reads.push({ size: [target.width, target.height], draw: args, get: [] });
            },
            getImageData: (...args: number[]) => {
              reads.at(-1)!.get = args;
              return { data: Uint8ClampedArray.from([...(kind ? read[kind] : [0, 0, 0]), 255]) };
            },
          }),
        }) as never;
      }) as typeof document.createElement);
      const press = (x: number, y: number) =>
        canvas.dispatchEvent(new MouseEvent('pointerdown', { clientX: x, clientY: y, bubbles: true }));
      const click = (x: number, y: number) =>
        canvas.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true }));
      return { manager, model, mesh, onAreaPicked, press, click, drawn, reads, intersect };
    }

    const offered = [
      { textureId: 'parts1', color: '#ff0000' },
      { textureId: 'parts2', color: '#0000ff' },
    ];

    it('a first click picks the area under the pointer from the offered areas texture, not from the screen', () => {
      const { manager, model, onAreaPicked, click } = readerScene();
      manager.registerClickHandler(
        () => model,
        () => null,
        () => offered,
      );
      click(50, 50);
      expect(onAreaPicked).toHaveBeenCalledTimes(1);
      expect(onAreaPicked).toHaveBeenCalledWith({
        modelId: 'model-1',
        textureId: 'parts1',
        color: '#ff0000',
        questionId: null,
        uv: [0.5, 0.5],
      });
    });

    it('reads the next offered areas texture when the first has no offered area there', () => {
      const { manager, model, onAreaPicked, click } = readerScene({ parts1: [255, 255, 255] });
      manager.registerClickHandler(
        () => model,
        () => null,
        () => offered,
      );
      click(50, 50);
      expect(onAreaPicked).toHaveBeenCalledTimes(1);
      expect(onAreaPicked).toHaveBeenCalledWith(expect.objectContaining({ textureId: 'parts2', color: '#0000ff' }));
    });

    it('a spot with no offered area still reports the colour of the first offered texture (the host says "no area here")', () => {
      const { manager, model, onAreaPicked, click } = readerScene({ parts1: [255, 255, 255], parts2: [255, 255, 255] });
      manager.registerClickHandler(
        () => model,
        () => null,
        () => offered,
      );
      click(50, 50);
      expect(onAreaPicked).toHaveBeenCalledTimes(1);
      expect(onAreaPicked).toHaveBeenCalledWith(expect.objectContaining({ textureId: 'parts1', color: '#ffffff' }));
    });

    it('only textures of offered areas are read: areas of one texture never pick from another', () => {
      const { manager, model, onAreaPicked, click, drawn } = readerScene({ parts1: [0, 0, 255] });
      manager.registerClickHandler(
        () => model,
        () => null,
        () => [offered[1]!],
      );
      click(50, 50);
      expect(drawn).toEqual(['parts2']);
      expect(onAreaPicked).toHaveBeenCalledWith(expect.objectContaining({ textureId: 'parts2', color: '#0000ff' }));
    });

    it('after a selection is cleared (the main texture shown again) a click still picks', () => {
      const { manager, model, onAreaPicked, click } = readerScene();
      let shown: string | null = null;
      manager.registerClickHandler(
        () => model,
        () => shown,
        () => offered,
      );
      click(50, 50);
      shown = 'parts1'; // an area selected: its highlight sets the areas texture
      click(50, 50);
      shown = null; // the selection cleared: the main texture again
      click(50, 50);
      expect(onAreaPicked).toHaveBeenCalledTimes(3);
      for (const [pick] of onAreaPicked.mock.calls) {
        expect(pick).toEqual(expect.objectContaining({ textureId: 'parts1', color: '#ff0000' }));
      }
    });

    it('#242: a drag never selects', () => {
      const { manager, model, onAreaPicked, press, click, intersect } = readerScene();
      manager.registerClickHandler(
        () => model,
        () => null,
        () => offered,
      );
      press(10, 10);
      click(10 + CLICK_DRAG_THRESHOLD_PX + 1, 10);
      expect(onAreaPicked).not.toHaveBeenCalled();
      expect(intersect).not.toHaveBeenCalled();
    });

    it('with no areas offered (the models detail on its main texture) a click picks nothing', () => {
      const { manager, model, onAreaPicked, click, intersect } = readerScene();
      manager.registerClickHandler(
        () => model,
        () => null,
        () => [],
      );
      click(50, 50);
      expect(onAreaPicked).not.toHaveBeenCalled();
      expect(intersect).not.toHaveBeenCalled();
    });

    it('offered areas of a texture the model does not have pick nothing', () => {
      const { manager, model, onAreaPicked, click } = readerScene();
      manager.registerClickHandler(
        () => model,
        () => null,
        () => [{ textureId: 'elsewhere', color: '#ff0000' }],
      );
      click(50, 50);
      expect(onAreaPicked).not.toHaveBeenCalled();
    });

    it('a quiz question keeps reading the texture on screen, whatever areas are offered', () => {
      const { manager, model, onAreaPicked, click, drawn } = readerScene();
      model.question = 'question-1';
      manager.registerClickHandler(
        () => model,
        () => null,
        () => offered,
      );
      click(50, 50);
      expect(drawn).toEqual(['main']);
      expect(onAreaPicked).toHaveBeenCalledWith(
        expect.objectContaining({ textureId: null, color: '#0a141e', questionId: 'question-1' }),
      );
    });

    it('after a selection on one texture, a click on an area of another texture still picks it (same as before it)', () => {
      const { manager, model, onAreaPicked, click } = readerScene({ parts1: [255, 255, 255] });
      let shown: string | null = null;
      manager.registerClickHandler(
        () => model,
        () => shown,
        () => offered,
      );
      click(50, 50);
      shown = 'parts1'; // an area of parts1 selected: its highlight sets parts1
      click(50, 50);
      expect(onAreaPicked.mock.calls.map(([pick]) => [pick.textureId, pick.color])).toEqual([
        ['parts2', '#0000ff'],
        ['parts2', '#0000ff'],
      ]);
    });

    it('the texture of the current selection is read first, so it wins where two textures have an area', () => {
      const { manager, model, onAreaPicked, click, drawn } = readerScene();
      let shown: string | null = null;
      manager.registerClickHandler(
        () => model,
        () => shown,
        () => offered,
      );
      click(50, 50);
      shown = 'parts2';
      click(50, 50);
      expect(drawn).toEqual(['parts1', 'parts2']);
      expect(onAreaPicked.mock.calls.map(([pick]) => pick.textureId)).toEqual(['parts1', 'parts2']);
    });

    it('a texel a few units off the area colour (a noisy painted edge) still picks that area', () => {
      const { manager, model, onAreaPicked, click } = readerScene({ parts1: [250, 3, 5] });
      manager.registerClickHandler(
        () => model,
        () => null,
        () => offered,
      );
      click(50, 50);
      expect(onAreaPicked).toHaveBeenCalledWith(expect.objectContaining({ textureId: 'parts1', color: '#fa0305' }));
    });

    it('reads only the texel under the pointer, copied to a 1 × 1 canvas', () => {
      const { manager, model, mesh, click, reads, intersect } = readerScene();
      intersect.mockReturnValue([{ uv: new THREE.Vector2(0.6, 0.3), object: mesh } as never]);
      manager.registerClickHandler(
        () => model,
        () => null,
        () => offered,
      );
      click(50, 50);
      // The images are 2 × 2: u 0.6 → column 1; v 0.3 → row floor((1 - 0.3) × 2) = 1 (rows run top-down).
      expect(reads[0]).toEqual({ size: [1, 1], draw: [1, 1, 1, 1, 0, 0, 1, 1], get: [0, 0, 1, 1] });
    });

    it('without the offered-areas getter: the shown areas texture is read, the main texture picks nothing', () => {
      const { manager, model, onAreaPicked, drawn } = readerScene();
      const click = (shown: string | null) =>
        manager.createClickHandler(
          () => model,
          () => shown,
        )({ clientX: 50, clientY: 50 } as MouseEvent);
      click(null);
      expect(onAreaPicked).not.toHaveBeenCalled();
      click('parts2');
      expect(drawn).toEqual(['parts2']);
      expect(onAreaPicked).toHaveBeenCalledWith(expect.objectContaining({ textureId: 'parts2', color: '#0000ff' }));
    });

    it('an areas texture on screen is read as before, the offered areas do not change it', () => {
      const { manager, model, onAreaPicked, click, drawn } = readerScene();
      manager.registerClickHandler(
        () => model,
        () => 'parts2',
        () => offered,
      );
      click(50, 50);
      expect(drawn).toEqual(['parts2']);
      expect(onAreaPicked).toHaveBeenCalledWith(expect.objectContaining({ textureId: 'parts2', color: '#0000ff' }));
    });
  });
});
