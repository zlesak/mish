import * as THREE from 'three';
import { textureSpot } from './uvSampling';
import type { Model } from './Model';
import { hexColorMatch } from './textureMask';
import type { AreaPick, PickArea } from './types';

type PickableImage = CanvasImageSource & { width: number; height: number };

/**
 * How far (CSS px) the pointer may move between press and click for the click to still pick an area (#242). Further
 * is a drag – the user rotated or moved the model with OrbitControls – and the browser's `click` after it is ignored,
 * so rotating never changes the selection. A few pixels absorb the jitter of a hand or a touch.
 */
export const CLICK_DRAG_THRESHOLD_PX = 5;

/**
 * Resize and pointer handling of one scene (ported from the old `core/EventManager.ts`): the canvas follows its
 * container, and a click on the model reads the texture colour under the pointer, which identifies the area.
 * The old debug overlay (a fixed `<div>` with the texture) was dropped: it was a developer tool with inline styles.
 */
export class EventManager {
  private resizeObserver: ResizeObserver | null = null;
  private clickHandler: ((event: MouseEvent) => void) | null = null;
  private pressHandler: ((event: MouseEvent) => void) | null = null;
  /** Where the last press started; `null` = no press seen (a click from the keyboard or a test). */
  private pressedAt: { x: number; y: number } | null = null;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly scene: THREE.Scene,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly element: HTMLCanvasElement,
    private readonly onAreaPicked?: (pick: AreaPick) => void,
  ) {}

  /** Sizes the canvas to its parent (viewport width and half its height, at least 200 px, when the parent is 0). */
  createResizeHandler(renderFn: (sized: boolean) => void): () => void {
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
      // `false`: a size above is of the window, not of the scene's box.
      renderFn(!!(parent.clientWidth || rect.width) && !!(parent.clientHeight || rect.height));
    };
  }

  registerResizeObserver(onResize: () => void): ResizeObserver | null {
    const parent = this.element.parentElement;
    if (!parent || typeof ResizeObserver === 'undefined') return null;
    // The handler writes the parent's size into the canvas: that must not size the parent back, also before the
    // stylesheet is there ("ResizeObserver loop", WebKit).
    this.element.style.contain = 'size';
    this.resizeObserver = new ResizeObserver(() => onResize());
    this.resizeObserver.observe(parent);
    return this.resizeObserver;
  }

  /**
   * Click → raycast → UV → colour of that texel; a click that ends a drag (#242) is ignored. The colour is read from
   * an areas texture's own pixels (#251), never from the screen:
   * - the host offers areas (`getPickAreas`, #480 – the chapter reader offers those of every areas texture, before and
   *   after a selection): from the textures those areas belong to. Order: the texture of the current selection (the
   *   one shown) first, then the order of the offered areas, which is the model's `otherTextures` order. The first
   *   texture whose texel is an offered area wins; with none, the first texture's colour is reported, so the host can
   *   say "no area here";
   * - nothing offered, an areas texture shown (or highlighted over the main one): from that texture;
   * - the model belongs to a quiz question: from the texture on screen, as before (offered areas are not read).
   * With nothing offered and the main texture shown (the models detail: no area list, no labels) a click picks nothing.
   */
  createClickHandler(
    getCurrentModel: () => Model | null,
    getLastTextureId: () => string | null,
    getPickAreas: () => readonly PickArea[] = () => [],
  ): (event: MouseEvent) => void {
    return (event) => {
      const pressed = this.pressedAt;
      this.pressedAt = null;
      if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > CLICK_DRAG_THRESHOLD_PX) return;
      const currentModel = getCurrentModel();
      const lastSelectedTextureId = getLastTextureId();
      if (!currentModel) return;
      // #480: the areas textures of what the host offers (only those the model has), the selected one first.
      const offered =
        currentModel.question === null ? offeredTextures(currentModel, getPickAreas(), lastSelectedTextureId) : [];
      if (lastSelectedTextureId === null && currentModel.question === null && offered.length === 0) return;

      const rect = this.renderer.domElement.getBoundingClientRect();
      const pointer = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(pointer, this.camera);
      const [hit] = raycaster.intersectObjects(this.scene.children, true);
      if (!hit?.uv) return;
      // The place in the areas texture as the material samples it: the file's own flip, wrapping and transform.
      const sampling = currentModel.uvSampling();
      const spot = textureSpot(sampling, hit.uv.x, hit.uv.y);
      if (!spot) return;
      const [u, v] = spot;
      /** From the top of the picture, as its rows are counted. */
      const down = sampling.flipY ? 1 - v : v;
      const report = (textureId: string | null, color: string) =>
        this.onAreaPicked?.({
          modelId: currentModel.id,
          textureId,
          color,
          questionId: currentModel.question,
          // AN-7 (R81): the place in the picture, v from its bottom edge (what the heatmap of picks draws).
          uv: [u, sampling.flipY ? v : 1 - v],
        });

      if (offered.length > 0) {
        let first: { textureId: string; color: string } | null = null;
        for (const { textureId, texture, colors } of offered) {
          const image = textureImage(texture);
          const color = image ? readColor(image, u, down) : null;
          if (!color) continue;
          if (colors.some((areaColor) => hexColorMatch(color, areaColor))) {
            report(textureId, color);
            return;
          }
          first ??= { textureId, color };
        }
        if (first) report(first.textureId, first.color);
        return;
      }

      // #251: the colour comes from the areas texture itself – what is on screen may be the main texture (or the
      // areas texture) with a highlight drawn in, whose colours belong to no area. Same UV square, any resolution.
      const areasTexture = lastSelectedTextureId ? currentModel.getOtherTexture(lastSelectedTextureId) : undefined;
      const material = (hit.object as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      const image = textureImage(areasTexture?.texture ?? null) ?? textureImage(material?.map ?? null);
      const color = image ? readColor(image, u, down) : null;
      if (color) report(lastSelectedTextureId, color);
    };
  }

  registerClickHandler(
    getCurrentModel: () => Model | null,
    getLastTextureId: () => string | null,
    getPickAreas?: () => readonly PickArea[],
  ): void {
    this.clickHandler = this.createClickHandler(getCurrentModel, getLastTextureId, getPickAreas);
    this.pressHandler = (event) => {
      this.pressedAt = { x: event.clientX, y: event.clientY };
    };
    this.renderer.domElement.addEventListener('pointerdown', this.pressHandler);
    this.renderer.domElement.addEventListener('click', this.clickHandler);
  }

  dispose(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.clickHandler) {
      this.renderer.domElement.removeEventListener('click', this.clickHandler);
      this.clickHandler = null;
    }
    if (this.pressHandler) {
      this.renderer.domElement.removeEventListener('pointerdown', this.pressHandler);
      this.pressHandler = null;
    }
  }
}

/** The pixel source of a texture: its image, a canvas (highlighted texture) or the source data. */
function textureImage(texture: THREE.Texture | null): PickableImage | null {
  if (!texture) return null;
  const image = (texture.image ?? (texture as { source?: { data?: unknown } }).source?.data) as PickableImage | null;
  return image && typeof image.width === 'number' ? image : null;
}

/**
 * `#rrggbb` of the texel at (`u` from the left, `down` from the top), both 0–1 (`null` when no 2D context is available). Only that texel is copied, to a 1 × 1
 * canvas: a full copy of a 4096² mask costs ~10 ms and 64 MiB per texture and click.
 */
function readColor(image: PickableImage, u: number, down: number): string | null {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb', alpha: false });
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = false;
  const x = Math.max(0, Math.min(image.width - 1, Math.floor(u * image.width)));
  const y = Math.max(0, Math.min(image.height - 1, Math.floor(down * image.height)));
  ctx.drawImage(image, x, y, 1, 1, 0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = ctx.getImageData(0, 0, 1, 1).data;
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

/**
 * The model's areas textures of the offered areas, each with its areas' colours: `selected` first, then in the order
 * the areas come.
 */
function offeredTextures(
  model: Model,
  areas: readonly PickArea[],
  selected: string | null,
): { textureId: string; texture: THREE.Texture; colors: string[] }[] {
  const textures: { textureId: string; texture: THREE.Texture; colors: string[] }[] = [];
  for (const { textureId, color } of areas) {
    const known = textures.find((t) => t.textureId === textureId);
    if (known) {
      known.colors.push(color);
      continue;
    }
    const entry = model.getOtherTexture(textureId);
    if (entry) textures.push({ textureId, texture: entry.texture, colors: [color] });
  }
  return textures.sort((a, b) => Number(b.textureId === selected) - Number(a.textureId === selected));
}
