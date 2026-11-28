import * as THREE from 'three';
import type { Model } from './Model';
import type { AreaPick } from './types';

type PickableImage = CanvasImageSource & { width: number; height: number };

/**
 * Resize and pointer handling of one scene (ported from the old `core/EventManager.ts`): the canvas follows its
 * container, and a click on the model reads the texture colour under the pointer, which identifies the area.
 * The old debug overlay (a fixed `<div>` with the texture) was dropped: it was a developer tool with inline styles.
 */
export class EventManager {
  private resizeObserver: ResizeObserver | null = null;
  private clickHandler: ((event: MouseEvent) => void) | null = null;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly scene: THREE.Scene,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly element: HTMLCanvasElement,
    private readonly onAreaPicked?: (pick: AreaPick) => void,
  ) {}

  /** Sizes the canvas to its parent (viewport width and half its height, at least 200 px, when the parent is 0). */
  createResizeHandler(renderFn: () => void): () => void {
    return () => {
      const parent = this.element.parentElement;
      if (!parent) return;

      const rect = parent.getBoundingClientRect();
      const width = parent.clientWidth || rect.width || window.innerWidth;
      const height = parent.clientHeight || rect.height || Math.max(200, Math.floor(window.innerHeight * 0.5));

      this.element.width = width;
      this.element.height = height;
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(width, height, false);
      renderFn();
    };
  }

  registerResizeObserver(onResize: () => void): ResizeObserver | null {
    const parent = this.element.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return null;
    this.resizeObserver = new ResizeObserver(() => onResize());
    this.resizeObserver.observe(parent);
    return this.resizeObserver;
  }

  /**
   * Click → raycast → UV → colour of that texel. Reported only when a texture with areas is shown or the model
   * belongs to a quiz question (otherwise a click on the plain model means nothing).
   */
  createClickHandler(
    getCurrentModel: () => Model | null,
    getLastTextureId: () => string | null,
  ): (event: MouseEvent) => void {
    return (event) => {
      const currentModel = getCurrentModel();
      const lastSelectedTextureId = getLastTextureId();
      if (!currentModel) return;
      if (lastSelectedTextureId === null && currentModel.question === null) return;

      const rect = this.renderer.domElement.getBoundingClientRect();
      const pointer = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(pointer, this.camera);
      const [hit] = raycaster.intersectObjects(this.scene.children, true);
      if (!hit?.uv) return;

      const material = (hit.object as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      const image = textureImage(material?.map ?? null);
      if (!image) return;

      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb', alpha: false });
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(image, 0, 0);

      const x = Math.max(0, Math.min(image.width - 1, Math.floor(hit.uv.x * image.width)));
      const y = Math.max(0, Math.min(image.height - 1, Math.floor((1 - hit.uv.y) * image.height)));
      const [r = 0, g = 0, b = 0] = ctx.getImageData(x, y, 1, 1).data;
      const color = '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);

      this.onAreaPicked?.({
        modelId: currentModel.id,
        textureId: lastSelectedTextureId,
        color,
        questionId: currentModel.question,
      });
    };
  }

  registerClickHandler(getCurrentModel: () => Model | null, getLastTextureId: () => string | null): void {
    this.clickHandler = this.createClickHandler(getCurrentModel, getLastTextureId);
    this.renderer.domElement.addEventListener('click', this.clickHandler);
  }

  dispose(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.clickHandler) {
      this.renderer.domElement.removeEventListener('click', this.clickHandler);
      this.clickHandler = null;
    }
  }
}

/** The pixel source of a texture: its image, a canvas (highlighted texture) or the source data. */
function textureImage(texture: THREE.Texture | null): PickableImage | null {
  if (!texture) return null;
  const image = (texture.image ?? (texture as { source?: { data?: unknown } }).source?.data) as PickableImage | null;
  return image && typeof image.width === 'number' ? image : null;
}
