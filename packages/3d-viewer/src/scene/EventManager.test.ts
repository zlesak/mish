import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLICK_DRAG_THRESHOLD_PX, EventManager } from './EventManager';
import { Model } from './Model';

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
});
