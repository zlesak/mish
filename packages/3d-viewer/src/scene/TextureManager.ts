import * as THREE from 'three';
import type { Model } from './Model';
import { download, linkSignals } from './download';
import type { AreaFocus, FocusMesh, FocusResponse, FocusView } from './areaFocus';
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
  /** Plain arrays of a geometry for the area focus, read once per geometry (#268). */
  private geometryData = new WeakMap<THREE.BufferGeometry, Omit<FocusMesh, 'name' | 'matrix'>>();
  /** The focus still being computed for the last highlight; the next highlight cancels it (DEVCR-268 m1). */
  private pendingFocus: AbortController | null = null;
  /** The host handles failures itself: a failed texture download is logged at debug level (the landing stage, #295). */
  quiet = false;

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
      if (this.quiet) console.debug('Error loading texture:', error);
      else console.error('Error loading texture:', error);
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
   * colour. The pixel work runs in a Web Worker; `null` when the model has no main texture or the mask is unknown.
   * With a `view` and a selected area the worker also computes where the camera should look at it (#268, `focus`:
   * target on the surface, mean normal, distance, occlusion) – over every mesh of the model, off the main thread.
   * The result resolves once the highlight is drawn; `focus` is a promise that settles later, so the next highlight
   * never waits for this one's focus. A new highlight or the `signal` (the scene's, aborted by dispose) cancels a
   * pending focus: its worker is terminated and the promise resolves to `null`.
   */
  async applyMaskToMainTexture(
    model: Model,
    textureId: string,
    maskColor: string | null,
    renderFn: () => void,
    opacity = 0.5,
    correct: { textureId: string; color: string } | null = null,
    base: HighlightBase = 'main',
    view: FocusView | null = null,
    signal?: AbortSignal,
  ): Promise<MaskResult<Model> | null> {
    this.cancelPendingFocus();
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

    const meshes = view && maskColor !== null ? this.focusMeshes(model) : [];
    if (view && meshes.length) request.focus = { meshes, sampling: model.uvSampling(), view };

    const worker = this.startWorker();
    const inbox = workerInbox(worker);
    let focus: Promise<AreaFocus | null> | null = null;
    try {
      inbox.post(request, [request.mainData, request.maskData, ...(correctRequest ? [correctRequest.maskData] : [])]);
      const highlight = await inbox.next(this.maskTimeoutMs);
      if ('error' in highlight) {
        console.error('Worker error message:', highlight.error);
        throw new Error(highlight.error);
      }
      if (!('mainData' in highlight)) throw new Error('Mask worker answered without the highlight');

      mainImageData.data.set(new Uint8ClampedArray(highlight.mainData));
      ctx.putImageData(mainImageData, 0, 0);
      const resultTexture = new THREE.CanvasTexture(resultCanvas);
      resultTexture.colorSpace = THREE.SRGBColorSpace;
      model.applyTexture(resultTexture);
      renderFn();

      // #268: the focus comes second, so the highlight is on screen while it is computed; the worker lives on until it
      // answers, times out or is cancelled.
      if (request.focus) focus = this.receiveFocus(inbox, worker, signal);
    } finally {
      if (!focus) {
        inbox.close();
        worker.terminate();
      }
    }

    return { model, lastSelectedTextureId: textureId, focus };
  }

  /**
   * Stops the camera-target computation of the last highlight, if it is still running (#268): its worker ends and
   * its focus resolves to `null`. Called when a new highlight starts and when the scene leaves the area (another
   * model shown, the model removed, the scene cleared).
   */
  cancelPendingFocus(): void {
    this.pendingFocus?.abort();
    this.pendingFocus = null;
  }

  /** The worker's second answer; a failed, late or cancelled focus is `null` (the camera stays where it is). */
  private async receiveFocus(
    inbox: ReturnType<typeof workerInbox>,
    worker: Worker,
    signal: AbortSignal | undefined,
  ): Promise<AreaFocus | null> {
    const job = new AbortController();
    this.pendingFocus = job;
    const link = linkSignals(job.signal, signal);
    const cancel = () => inbox.cancel();
    link.signal.addEventListener('abort', cancel);
    try {
      if (link.signal.aborted) return null;
      const answer = await inbox.next(this.maskTimeoutMs);
      if ('focus' in answer) return answer.focus;
      if ('focusError' in answer) console.warn('Area focus failed:', answer.focusError);
      return null;
    } catch (error) {
      if (!link.signal.aborted) console.warn('Area focus failed:', error);
      return null;
    } finally {
      link.signal.removeEventListener('abort', cancel);
      link.release();
      inbox.close();
      worker.terminate();
      if (this.pendingFocus === job) this.pendingFocus = null;
    }
  }

  /**
   * Every visible mesh of the model for the area focus (#268): local positions, index and UVs (read through the
   * attribute accessors, so quantised or interleaved glTF data arrives as plain floats) and the world matrix. The
   * arrays of a geometry are read once and kept for the next highlight; the worker gets copies.
   */
  private focusMeshes(model: Model): FocusMesh[] {
    const root = model.modelLoader;
    if (!root) return [];
    root.updateMatrixWorld(true);
    const meshes: FocusMesh[] = [];
    root.traverseVisible((child) => {
      const mesh = child as THREE.Mesh;
      const geometry = mesh.isMesh ? mesh.geometry : null;
      if (!geometry?.attributes['position']) return;
      let data = this.geometryData.get(geometry);
      if (!data) {
        data = readGeometry(geometry);
        this.geometryData.set(geometry, data);
      }
      meshes.push({
        name: mesh.name || mesh.parent?.name || '',
        ...data,
        matrix: Array.from(mesh.matrixWorld.elements),
      });
    });
    return meshes;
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
}

/** Positions, index and UVs of a geometry as plain arrays (accessors decode normalised and interleaved data). */
function readGeometry(geometry: THREE.BufferGeometry): Omit<FocusMesh, 'name' | 'matrix'> {
  const position = geometry.attributes['position']!;
  const positions = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    positions[i * 3] = position.getX(i);
    positions[i * 3 + 1] = position.getY(i);
    positions[i * 3 + 2] = position.getZ(i);
  }
  const uv = geometry.attributes['uv'];
  let uvs: Float32Array | null = null;
  if (uv) {
    uvs = new Float32Array(uv.count * 2);
    for (let i = 0; i < uv.count; i++) {
      uvs[i * 2] = uv.getX(i);
      uvs[i * 2 + 1] = uv.getY(i);
    }
  }
  const index = geometry.index ? Uint32Array.from(geometry.index.array as ArrayLike<number>) : null;
  return { positions, index, uvs };
}

type WorkerAnswer = MaskResponse | FocusResponse;

/**
 * Messages of one highlight worker in order: the highlight, then (when asked) the focus. Each wait has its own
 * timeout; a worker error fails the wait that is running or the next one.
 */
function workerInbox(worker: Worker) {
  const queue: WorkerAnswer[] = [];
  let failure: { error: unknown } | null = null;
  let waiting: { resolve: (answer: WorkerAnswer) => void; reject: (error: unknown) => void } | null = null;
  worker.onmessage = (event: MessageEvent<WorkerAnswer>) => {
    if (waiting) waiting.resolve(event.data);
    else queue.push(event.data);
  };
  worker.onerror = (event: ErrorEvent) => {
    console.error('Worker error:', event);
    if (waiting) waiting.reject(event);
    else failure = { error: event };
  };
  return {
    post(request: MaskRequest, transfer: Transferable[]) {
      worker.postMessage(request, transfer);
    },
    next(timeoutMs: number): Promise<WorkerAnswer> {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      if (failure) return Promise.reject(failure.error);
      return new Promise<WorkerAnswer>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting = null;
          console.error('Mask worker timed out after', timeoutMs, 'ms');
          reject(new Error(`Mask worker timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        const settle = () => {
          clearTimeout(timer);
          waiting = null;
        };
        waiting = {
          resolve: (answer) => {
            settle();
            resolve(answer);
          },
          reject: (error) => {
            settle();
            reject(error);
          },
        };
      });
    },
    /** Fails the running wait (a cancelled focus). */
    cancel() {
      waiting?.reject(new DOMException('Area focus cancelled', 'AbortError'));
    },
    close() {
      worker.onmessage = null;
      worker.onerror = null;
    },
  };
}
