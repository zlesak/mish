import * as THREE from 'three';
import type { Model } from './Model';
import { download, isAbortError, linkSignals } from './download';
import type { AreaAnchor } from './areaAnchors';
import type { AreaFocus, FocusView } from './areaFocus';
import type { AnchorArea, AreaIndexImage } from './areaIndex';
import type { AnchorsRequest, AnchorsResponse, FocusResponse } from './areaMessages';
import type { FocusMesh } from './worldMesh';
import { meshBuffers } from './meshBuffers';
import type { MaskRequest, MaskResponse } from './textureMask';
import type { AuthHeaders, HighlightBase, MaskResult, ModelSwitchResult, ProgressCallback, RGB } from './types';

type SizedImage = CanvasImageSource & { width: number; height: number };

export interface AddTextureOptions {
  onProgress?: ProgressCallback;
  signal?: AbortSignal;
  /** Readies what a new file in the place of the shown one needs (#805); the old one is shown meanwhile. */
  ready?: (texture: THREE.Texture) => Promise<void> | undefined;
  sourceOf?: (map: THREE.Texture) => THREE.Texture | undefined;
}

export interface MaskOptions {
  opacity?: number;
  correct?: { textureId: string; color: string } | null;
  base?: HighlightBase;
  view?: FocusView | null;
  signal?: AbortSignal | undefined;
}

interface MaskSource {
  textureId: string;
  maskColor: string | null;
  mainImage: SizedImage;
  maskImage: SizedImage;
}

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
  /** Anchors of the area callouts (#286) per model and texture, computed once; the areas they were computed for keep them honest. */
  /** The anchors computations run one at a time (see {@link computeAreaAnchors}). */
  private anchorChain: Promise<void> = Promise.resolve();
  private anchorCache = new WeakMap<
    Model,
    Map<string, { signature: string; image: unknown; anchors: AreaAnchor[]; areaIndex: AreaIndexImage }>
  >();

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
      // A cancelled download (#577) is no failure.
      if (!isAbortError(error)) {
        if (this.quiet) console.debug('Error loading texture:', error);
        else console.error('Error loading texture:', error);
      }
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

  /**
   * A texture decoded or keyed after its load was given up is freed, not kept: a newer file may be there already. It is
   * the abort that is thrown, so that the load is not taken for done and is asked for again (#805).
   */
  private dropGivenUp(texture: THREE.Texture, signal: AbortSignal | undefined): void {
    if (!signal?.aborted) return;
    texture.dispose();
    signal.throwIfAborted();
  }

  async addMainTexture(
    textureUrl: string,
    model: Model,
    auth: AuthHeaders,
    onProgress?: ProgressCallback,
    signal?: AbortSignal,
  ): Promise<void> {
    const texture = await this.loadTextureWithAuth(textureUrl, auth, onProgress, signal);
    this.dropGivenUp(texture, signal);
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
    { onProgress, signal, ready, sourceOf }: AddTextureOptions = {},
  ): Promise<void> {
    const held = model.getOtherTexture(textureId);
    // This file is here: asked again when a newer one was given up before it arrived.
    if (held && held.texture.userData['url'] === textureUrl) return;
    try {
      // A clone shares the picture and is disposed by itself.
      const main = model.mainTexture === textureUrl ? model.loadedMainTexture : null;
      const texture = main ? main.clone() : await this.loadTextureWithAuth(textureUrl, auth, onProgress, signal);
      this.dropGivenUp(texture, signal);
      texture.userData['url'] = textureUrl;
      if (!model.hasOtherTexture(textureId)) return model.addOtherTexture(textureId, texture);
      model.alignTextureToModelMaterial(texture);
      await ready?.(texture);
      this.dropGivenUp(texture, signal);
      model.replaceOtherTexture(textureId, texture, sourceOf);
    } catch (error) {
      if (!signal?.aborted) model.failedTextures.add(textureId);
      throw error;
    }
  }

  async removeOtherTexture(model: Model, textureId: string): Promise<string | null> {
    model.removeOtherTexture(textureId);
    return null;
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
   * pending focus: its worker is terminated and the promise resolves to `null`. The `signal` also stops a highlight
   * not drawn yet: the worker is terminated and the call rejects with an `AbortError` (#577).
   */
  async applyMaskToMainTexture(
    model: Model,
    textureId: string,
    maskColor: string | null,
    renderFn: () => void,
    options: MaskOptions = {},
  ): Promise<MaskResult<Model> | null> {
    const { base = 'main', signal } = options;
    this.cancelPendingFocus();
    if (base === 'main' && !model.loadedMainTexture) return null;

    const maskEntry = model.getOtherTexture(textureId);
    if (!maskEntry) {
      // A damaged one was reported when it failed to load (#677).
      if (!model.failedTextures.has(textureId)) console.error('Mask texture not found:', textureId);
      return null;
    }

    const maskImage = maskEntry.texture.image as SizedImage | null;
    // #251: `shown` draws on the areas texture itself (a quiz question), which then stays on screen.
    const mainImage = base === 'shown' ? maskImage : (model.loadedMainTexture!.image as SizedImage | null);
    if (!mainImage || !maskImage) return { model, lastSelectedTextureId: textureId };

    const { resultCanvas, ctx, mainImageData, request, correctRequest } = this.maskRequest(
      model,
      { textureId, maskColor, mainImage, maskImage },
      options,
    );

    signal?.throwIfAborted();
    const worker = this.startWorker();
    const inbox = workerInbox(worker);
    let focus: ReturnType<TextureManager['receiveFocus']> | null = null;
    const cancel = () => inbox.cancel();
    signal?.addEventListener('abort', cancel);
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
      // Without a main texture the model keeps its shape under the area (#879).
      resultTexture.userData['painted'] = base === 'shown' && !model.loadedMainTexture;
      resultTexture.colorSpace = THREE.SRGBColorSpace;
      model.applyTexture(resultTexture);
      renderFn();

      // #268: the focus comes second, so the highlight is on screen while it is computed; the worker lives on until it
      // answers, times out or is cancelled.
      if (request.focus) focus = this.receiveFocus(inbox, worker, signal);
    } finally {
      signal?.removeEventListener('abort', cancel);
      if (!focus) {
        inbox.close();
        worker.terminate();
      }
    }

    return { model, lastSelectedTextureId: textureId, ...focusesOf(focus, !!correctRequest) };
  }

  /** The canvas the highlight is drawn on (the picture under it already there) and what the worker gets. */
  private maskRequest(
    model: Model,
    { textureId, maskColor, mainImage, maskImage }: MaskSource,
    { opacity = 0.5, correct = null, base = 'main', view = null }: MaskOptions,
  ) {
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

    const meshes = view && (maskColor !== null || correctRequest) ? this.focusMeshes(model) : [];
    if (view && meshes.length) request.focus = { meshes, sampling: model.uvSampling(), view };

    return { resultCanvas, ctx, mainImageData, request, correctRequest };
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
  ): Promise<{ focus: AreaFocus | null; correctFocus?: AreaFocus | null; bothFocus?: AreaFocus | null }> {
    const job = new AbortController();
    this.pendingFocus = job;
    const link = linkSignals(job.signal, signal);
    const cancel = () => inbox.cancel();
    link.signal.addEventListener('abort', cancel);
    try {
      if (link.signal.aborted) return { focus: null };
      const answer = await inbox.next(this.maskTimeoutMs);
      if ('focus' in answer) return answer;
      if ('focusError' in answer) console.warn('Area focus failed:', answer.focusError);
      return { focus: null };
    } catch (error) {
      if (!link.signal.aborted) console.warn('Area focus failed:', error);
      return { focus: null };
    } finally {
      link.signal.removeEventListener('abort', cancel);
      link.release();
      inbox.close();
      worker.terminate();
      if (this.pendingFocus === job) this.pendingFocus = null;
    }
  }

  /**
   * The anchors of the callouts of every area of one texture (#286): a surface point and normal per area, computed in a
   * worker of their own over the model's meshes and the texture's mask pixels, once per model and texture (the cache
   * keeps them while the areas stay the same). Never part of a highlight, so it holds nothing back; `signal` (another
   * texture or model, the toggle, dispose) stops the worker. The computations run one after another (a chapter asks
   * for every texture of its model at once; the mesh buffers go to one worker at a time, transferred, not copied).
   * `null`: the model or the texture is not there (yet), it failed, or it was cancelled – nothing is cached then.
   */
  computeAreaAnchors(
    model: Model,
    textureId: string,
    areas: readonly AnchorArea[],
    signal?: AbortSignal,
  ): Promise<AreaAnchor[] | null> {
    const run = this.anchorChain.then(() => this.runAreaAnchors(model, textureId, areas, signal));
    this.anchorChain = run.then(
      () => undefined,
      // eslint-disable-next-line mish/no-dropped-rejection -- the caller gets the failure from `run`; the chain only orders
      () => undefined,
    );
    return run;
  }

  private async runAreaAnchors(
    model: Model,
    textureId: string,
    areas: readonly AnchorArea[],
    signal?: AbortSignal,
  ): Promise<AreaAnchor[] | null> {
    const signature = areas.map((area) => `${area.key}=${area.color.r},${area.color.g},${area.color.b}`).join(';');
    const image = model.getOtherTexture(textureId)?.texture.image as SizedImage | null | undefined;
    const cached = this.anchorCache.get(model)?.get(textureId);
    // Of this very picture: a new file under the same id is computed again (#787).
    if (cached?.signature === signature && cached.image === image) return cached.anchors;
    if (signal?.aborted) return null;
    if (!image || !image.width || !image.height || !model.modelLoader) return null;

    let worker: Worker | null = null;
    let inbox: ReturnType<typeof workerInbox> | null = null;
    const cancel = () => inbox?.cancel();
    signal?.addEventListener('abort', cancel);
    try {
      const taken = this.takeFocusMeshes(model);
      if (!taken.meshes.length || !areas.length) return [];
      const { width, height } = image;
      const maskData = this.readPixels(image, width, height);
      const request: AnchorsRequest = {
        kind: 'anchors',
        meshes: taken.meshes,
        sampling: model.uvSampling(),
        areas: areas.map((area) => ({ key: area.key, color: { ...area.color } })),
        maskData: maskData.buffer as ArrayBuffer,
        width,
        height,
      };
      worker = this.startWorker();
      inbox = workerInbox(worker);
      inbox.post(request, [request.maskData, ...meshBuffers(request.meshes)]);
      const answer = await inbox.next(this.maskTimeoutMs);
      // The buffers come back with the answer: the next request or highlight finds them where they were.
      if ('meshes' in answer && answer.meshes) this.returnFocusMeshes(taken.geometries, answer.meshes);
      if (signal?.aborted) return null;
      if ('anchors' in answer) {
        let perTexture = this.anchorCache.get(model);
        if (!perTexture) this.anchorCache.set(model, (perTexture = new Map()));
        const anchors = answer.anchors.map((anchor) => ({ ...anchor, texture: textureId }));
        perTexture.set(textureId, { signature, image, anchors, areaIndex: answer.areaIndex });
        return anchors;
      }
      if ('anchorsError' in answer) console.warn('Area callouts failed:', answer.anchorsError);
      return null;
    } catch (error) {
      if (!signal?.aborted) console.warn('Area callouts failed:', error);
      return null;
    } finally {
      signal?.removeEventListener('abort', cancel);
      inbox?.close();
      worker?.terminate();
    }
  }

  /**
   * The area-index image of a texture (#453), built by the worker together with its anchors: `null` until
   * {@link computeAreaAnchors} has answered for that model and texture.
   */
  areaIndex(model: Model, textureId: string): AreaIndexImage | null {
    const cached = this.anchorCache.get(model)?.get(textureId);
    return cached && cached.image === model.getOtherTexture(textureId)?.texture.image ? cached.areaIndex : null;
  }

  /**
   * The meshes for the anchors worker, whose arrays are *transferred*: they leave the per-geometry cache (the next
   * reader reads the geometry again) until {@link returnFocusMeshes} puts them back.
   */
  private takeFocusMeshes(model: Model): { geometries: THREE.BufferGeometry[]; meshes: FocusMesh[] } {
    const geometries: THREE.BufferGeometry[] = [];
    const meshes = this.focusMeshes(model, geometries);
    for (const geometry of new Set(geometries)) this.geometryData.delete(geometry);
    return { geometries, meshes };
  }

  private returnFocusMeshes(geometries: readonly THREE.BufferGeometry[], meshes: readonly FocusMesh[]): void {
    meshes.forEach((mesh, i) => {
      const geometry = geometries[i];
      if (!geometry || this.geometryData.has(geometry)) return;
      this.geometryData.set(geometry, { positions: mesh.positions, index: mesh.index, uvs: mesh.uvs });
    });
  }

  /**
   * Every visible mesh of the model for the area focus (#268): local positions, index and UVs (read through the
   * attribute accessors, so quantised or interleaved glTF data arrives as plain floats) and the world matrix. The
   * arrays of a geometry are read once and kept for the next highlight; the worker gets copies.
   */
  private focusMeshes(model: Model, geometries?: THREE.BufferGeometry[]): FocusMesh[] {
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
      geometries?.push(geometry);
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

/** The focus of the highlight and, beside a correct area, that area's and the one of both. */
function focusesOf(
  focus: Promise<{ focus: AreaFocus | null; correctFocus?: AreaFocus | null; bothFocus?: AreaFocus | null }> | null,
  withCorrect: boolean,
) {
  return {
    focus: focus && focus.then((found) => found.focus),
    ...(focus && withCorrect
      ? {
          correctFocus: focus.then((found) => found.correctFocus ?? null),
          bothFocus: focus.then((found) => found.bothFocus ?? null),
        }
      : {}),
  };
}

type WorkerAnswer = MaskResponse | FocusResponse | AnchorsResponse;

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
    post(request: MaskRequest | AnchorsRequest, transfer: Transferable[]) {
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
    /** Fails the running wait (a cancelled highlight or focus). */
    cancel() {
      waiting?.reject(new DOMException('Cancelled', 'AbortError'));
    },
    close() {
      worker.onmessage = null;
      worker.onerror = null;
    },
  };
}
