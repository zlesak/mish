import * as THREE from 'three';
import type { Model } from './Model';
import { download } from './download';
import type { MaskRequest, MaskResponse } from './textureMask';
import type { AuthHeaders, HighlightBase, MaskResult, ModelSwitchResult, ProgressCallback, RGB } from './types';

type SizedImage = CanvasImageSource & { width: number; height: number };

/** How long one area highlight may take in the worker (a 4096² texture takes well under a second). */
export const MASK_TIMEOUT_MS = 15_000;

/**
 * Draws a mask over the whole main-texture canvas (#251): both textures span the same UV square, so the mask is scaled
 * to the main texture's size whatever its own resolution (the seeded sphere has a 64 px areas texture over a 128 px
 * main one; drawn unscaled it covered only the top-left quarter). Nearest neighbour – smoothing would blend area
 * colours at their borders into colours of no area.
 */
function drawScaled(ctx: CanvasRenderingContext2D, image: SizedImage, width: number, height: number): void {
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(image, 0, 0, width, height);
}

/**
 * Starts the area-highlight worker. The worker file is referenced as an asset (`new URL` on its own, not inside
 * `new Worker(…)`): the apps build it with `pluginIsolatedWorkers` (@mish/mf-config) as a plain script without the
 * Module Federation runtime, which a `new Worker(new URL(…))` chunk would get injected and which throws in a worker
 * realm (BUG 1 of the real-model validation). Do not merge the two statements; the release check would fail.
 */
export function createMaskWorker(): Worker {
  const url = new URL('./textureMask.worker.ts', import.meta.url);
  return new Worker(url);
}

/**
 * Texture operations (ported from the old `core/TextureManager.ts`): authenticated loading, main and other textures,
 * switching, the area highlight in a Web Worker, and finding the 3D point of a highlighted area.
 */
export class TextureManager {
  /**
   * @param startWorker creates the area-highlight worker (one per highlight, terminated afterwards)
   * @param maskTimeoutMs a worker that does not answer in time is terminated and the highlight fails with an error,
   *   so a hung worker cannot block the scene's operation queue; the next highlight starts a new worker
   */
  constructor(
    private readonly startWorker: () => Worker = createMaskWorker,
    private readonly maskTimeoutMs = MASK_TIMEOUT_MS,
  ) {}

  /**
   * Downloads an image with `fetch` + `Authorization` (R16: textures via fetch → blob, no token in the URL), decodes
   * it through an `<img>` from a `blob:` URL and wraps it in a texture. The `blob:` URL is revoked once decoded.
   */
  async loadTextureWithAuth(
    url: string,
    auth: AuthHeaders,
    onProgress?: ProgressCallback,
    signal?: AbortSignal,
  ): Promise<THREE.Texture> {
    onProgress?.(0, 'preparing');
    let data: ArrayBuffer;
    try {
      data = await download(url, auth, signal, (loaded, total) =>
        onProgress?.(Number.isFinite(total) ? Math.round((loaded / total) * 100) : -1, 'downloading-texture'),
      );
    } catch (error) {
      console.error('Error loading texture:', error);
      throw error;
    }

    const objectUrl = URL.createObjectURL(new Blob([data]));
    return new Promise<THREE.Texture>((resolve, reject) => {
      const img = document.createElement('img');
      img.onload = () => {
        URL.revokeObjectURL(objectUrl);
        const texture = new THREE.Texture(img);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.needsUpdate = true;
        onProgress?.(100, 'texture-loaded');
        resolve(texture);
      };
      img.onerror = (event) => {
        URL.revokeObjectURL(objectUrl);
        reject(event);
      };
      img.src = objectUrl;
    });
  }

  async addMainTexture(
    textureUrl: string,
    model: Model,
    auth: AuthHeaders,
    onProgress?: ProgressCallback,
    signal?: AbortSignal,
  ): Promise<void> {
    const texture = await this.loadTextureWithAuth(textureUrl, auth, onProgress, signal);
    model.setMainTexture(textureUrl, texture);
  }

  /** Removes the main texture and puts back the materials from the file; other textures stay. */
  async removeMainTexture(model: Model): Promise<string | null> {
    model.clearMainTexture();
    model.restoreBaseMaterials();
    return null;
  }

  async addOtherTexture(
    textureUrl: string,
    textureId: string,
    model: Model,
    auth: AuthHeaders,
    onProgress?: ProgressCallback,
    signal?: AbortSignal,
  ): Promise<void> {
    if (model.hasOtherTexture(textureId)) {
      console.error('addOtherTexture: textureId already present', textureId);
      return;
    }
    const texture = await this.loadTextureWithAuth(textureUrl, auth, onProgress, signal);
    model.addOtherTexture(textureId, texture);
  }

  async removeOtherTexture(model: Model, textureId: string): Promise<string | null> {
    model.removeOtherTexture(textureId);
    return null;
  }

  async removeOtherTextures(model: Model): Promise<void> {
    for (const textureId of model.otherTextures.map((t) => t.textureId)) {
      await this.removeOtherTexture(model, textureId);
    }
  }

  /** Shows another texture; an unknown id falls back to the main texture. */
  async switchOtherTexture(textureId: string, model: Model): Promise<ModelSwitchResult<Model>> {
    const entry = model.getOtherTexture(textureId);
    return entry ? this.switchTexture(model, entry.texture, textureId) : this.switchToMainTexture(model);
  }

  /** Shows the main texture, or the materials from the file when there is none. */
  async switchToMainTexture(model: Model): Promise<ModelSwitchResult<Model>> {
    if (!model.loadedMainTexture) {
      model.restoreBaseMaterials();
      return { model, lastSelectedTextureId: null };
    }
    return this.switchTexture(model, model.loadedMainTexture, null);
  }

  private async switchTexture(
    model: Model,
    texture: THREE.Texture,
    textureId: string | null,
  ): Promise<ModelSwitchResult<Model>> {
    model.applyTexture(texture);
    return { model, lastSelectedTextureId: textureId };
  }

  /**
   * Highlights one area: blends `maskColor` over the main texture wherever the mask texture `textureId` has that
   * colour. The pixel work runs in a Web Worker; the result is the 3D centre of the area (for the camera) or `null`
   * when the model has no main texture or the mask is unknown.
   */
  async applyMaskToMainTexture(
    model: Model,
    textureId: string,
    maskColor: string | null,
    renderFn: () => void,
    opacity = 0.5,
    correct: { textureId: string; color: string } | null = null,
    base: HighlightBase = 'main',
  ): Promise<MaskResult<Model> | null> {
    if (base === 'main' && !model.loadedMainTexture) return null;

    const maskEntry = model.getOtherTexture(textureId);
    if (!maskEntry) {
      console.error('Mask texture not found:', textureId);
      return null;
    }

    const maskImage = maskEntry.texture.image as SizedImage | null;
    // #251: `shown` draws on the areas texture itself (a quiz question), which then stays on screen.
    const mainImage = base === 'shown' ? maskImage : (model.loadedMainTexture!.image as SizedImage | null);
    if (!mainImage || !maskImage) return { model, lastSelectedTextureId: textureId };

    const { width, height } = mainImage;
    const resultCanvas = document.createElement('canvas');
    resultCanvas.width = width;
    resultCanvas.height = height;
    const ctx = resultCanvas.getContext('2d')!;
    ctx.drawImage(mainImage, 0, 0);

    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = width;
    maskCanvas.height = height;
    const maskCtx = maskCanvas.getContext('2d')!;
    drawScaled(maskCtx, maskImage, width, height);

    const mainImageData = ctx.getImageData(0, 0, width, height);
    const mainData = new Uint8ClampedArray(mainImageData.data);
    const maskData = new Uint8ClampedArray(maskCtx.getImageData(0, 0, width, height).data);
    const originalData = new Uint8ClampedArray(mainData);
    let correctRequest: MaskRequest['correct'] = null;
    const correctEntry = correct ? model.getOtherTexture(correct.textureId) : null;
    if (correct && correctEntry) {
      const same = correct.textureId === textureId;
      const correctImage = correctEntry.texture.image as SizedImage | null;
      if (same || correctImage) {
        const copy = same ? new Uint8ClampedArray(maskData) : this.readPixels(correctImage!, width, height);
        correctRequest = { maskData: copy.buffer as ArrayBuffer, colorRgb: this.hexToRgb(correct.color) };
      }
    }
    const request: MaskRequest = {
      mainData: mainData.buffer,
      maskData: maskData.buffer,
      maskColorRgb: maskColor === null ? null : this.hexToRgb(maskColor),
      width,
      height,
      opacity,
      correct: correctRequest,
      ...(base === 'shown' ? { style: 'dim-others' as const } : {}),
    };

    const worker = this.startWorker();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await new Promise<ArrayBuffer>((resolve, reject) => {
        timer = setTimeout(() => {
          console.error('Mask worker timed out after', this.maskTimeoutMs, 'ms');
          reject(new Error(`Mask worker timed out after ${this.maskTimeoutMs} ms`));
        }, this.maskTimeoutMs);
        worker.onmessage = (event: MessageEvent<MaskResponse>) => {
          if ('error' in event.data) {
            console.error('Worker error message:', event.data.error);
            reject(new Error(event.data.error));
            return;
          }
          resolve(event.data.mainData);
        };
        worker.onerror = (event: ErrorEvent) => {
          console.error('Worker error:', event);
          reject(event);
        };
        worker.postMessage(request, [
          request.mainData,
          request.maskData,
          ...(correctRequest ? [correctRequest.maskData] : []),
        ]);
      });

      mainImageData.data.set(new Uint8ClampedArray(result));
      ctx.putImageData(mainImageData, 0, 0);
      const resultTexture = new THREE.CanvasTexture(resultCanvas);
      resultTexture.colorSpace = THREE.SRGBColorSpace;
      model.applyTexture(resultTexture);
    } finally {
      clearTimeout(timer);
      worker.terminate();
    }

    // The camera flies to the selected area only; a result view with the correct area outlined keeps the view the
    // student chose.
    const maskCenter =
      maskColor === null || correctRequest || base === 'shown'
        ? null
        : this.findMaskCenterOn3DSurface(model, originalData, mainImageData.data, width, height);
    renderFn();
    return { model, lastSelectedTextureId: textureId, maskCenter };
  }

  private readPixels(image: SizedImage, width: number, height: number): Uint8ClampedArray {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    drawScaled(context, image, width, height);
    return new Uint8ClampedArray(context.getImageData(0, 0, width, height).data);
  }

  /** `#rgb` / `#rrggbb` (with or without `#`) → RGB 0–255. */
  hexToRgb(hex: string): RGB {
    let value = hex.replace('#', '');
    if (value.length === 3) value = [...value].map((c) => c + c).join('');
    const num = Number.parseInt(value, 16);
    return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
  }

  /** Did the highlight change this pixel noticeably (sum of RGB differences above `threshold`)? */
  private isPixelChanged(
    originalData: Uint8ClampedArray,
    resultData: Uint8ClampedArray,
    x: number,
    y: number,
    width: number,
    height: number,
    threshold = 30,
  ): boolean {
    if (x < 0 || x >= width || y < 0 || y >= height) return false;
    const i = (y * width + x) * 4;
    const diff = (k: number) => Math.abs((originalData[i + k] ?? 0) - (resultData[i + k] ?? 0));
    return diff(0) + diff(1) + diff(2) > threshold;
  }

  /** At least two of the triangle's UV corners fall on changed pixels. */
  private triangleHasChange(
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    u2: number,
    v2: number,
    originalData: Uint8ClampedArray,
    resultData: Uint8ClampedArray,
    width: number,
    height: number,
  ): boolean {
    const changed = (u: number, v: number) =>
      this.isPixelChanged(originalData, resultData, Math.floor(u * width), Math.floor((1 - v) * height), width, height);
    const c0 = changed(u0, v0);
    const c1 = changed(u1, v1);
    const c2 = changed(u2, v2);
    return (c0 && c1) || (c1 && c2) || (c2 && c0);
  }

  /**
   * World position of the highlighted area: area-weighted centre of the triangles whose UVs fall on changed pixels,
   * or `null` when none does.
   */
  private findMaskCenterOn3DSurface(
    model: Model,
    originalData: Uint8ClampedArray,
    resultData: Uint8ClampedArray,
    width: number,
    height: number,
  ): THREE.Vector3 | null {
    const mesh = this.lastMesh(model, (m) => !!m.geometry?.attributes['uv']);
    if (!mesh) return null;

    const geometry = mesh.geometry;
    const positionAttr = geometry.attributes['position'];
    const uvAttr = geometry.attributes['uv'];
    if (!positionAttr || !uvAttr) return null;
    const indexAttr = geometry.index;
    mesh.updateMatrixWorld(true);

    const centerWorld = new THREE.Vector3();
    let totalWeight = 0;
    const triangleCount = (indexAttr ? indexAttr.count : positionAttr.count) / 3;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();

    for (let t = 0; t < triangleCount; t++) {
      const i0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
      const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;
      const hit = this.triangleHasChange(
        uvAttr.getX(i0),
        uvAttr.getY(i0),
        uvAttr.getX(i1),
        uvAttr.getY(i1),
        uvAttr.getX(i2),
        uvAttr.getY(i2),
        originalData,
        resultData,
        width,
        height,
      );
      if (!hit) continue;

      a.fromBufferAttribute(positionAttr, i0).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(positionAttr, i1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(positionAttr, i2).applyMatrix4(mesh.matrixWorld);
      const triangleCenter = new THREE.Vector3().add(a).add(b).add(c).divideScalar(3);
      const area = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).length() * 0.5;
      centerWorld.add(triangleCenter.multiplyScalar(area));
      totalWeight += area;
    }

    return totalWeight === 0 ? null : centerWorld.divideScalar(totalWeight);
  }

  /**
   * Normal of the triangle nearest to `worldPosition` (first 10 000 triangles), for turning the camera to face a
   * highlighted area; `(0, 0, 1)` when the model has no mesh.
   */
  getSurfaceNormal(model: Model, worldPosition: THREE.Vector3): THREE.Vector3 {
    const mesh = this.lastMesh(model, (m) => !!m.geometry?.attributes['position']);
    const positionAttr = mesh?.geometry.attributes['position'];
    if (!mesh || !positionAttr) return new THREE.Vector3(0, 0, 1);

    const indexAttr = mesh.geometry.index;
    mesh.updateMatrixWorld(true);
    let closestDistance = Infinity;
    let closestNormal = new THREE.Vector3(0, 0, 1);
    const triangleCount = (indexAttr ? indexAttr.count : positionAttr.count) / 3;

    for (let t = 0; t < triangleCount && t < 10000; t++) {
      const corner = (k: number) =>
        new THREE.Vector3()
          .fromBufferAttribute(positionAttr, indexAttr ? indexAttr.getX(t * 3 + k) : t * 3 + k)
          .applyMatrix4(mesh.matrixWorld);
      const a = corner(0);
      const b = corner(1);
      const c = corner(2);
      const distance = new THREE.Vector3().add(a).add(b).add(c).divideScalar(3).distanceTo(worldPosition);
      if (distance < closestDistance) {
        closestDistance = distance;
        closestNormal = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
      }
    }
    return closestNormal;
  }

  /** The last mesh of the model that passes `accept` (the old code kept overwriting the match while traversing). */
  private lastMesh(model: Model, accept: (mesh: THREE.Mesh) => boolean): THREE.Mesh | null {
    let found: THREE.Mesh | null = null;
    model.modelLoader?.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh && accept(mesh)) found = mesh;
    });
    return found;
  }
}
