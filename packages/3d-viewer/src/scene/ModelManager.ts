import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Model } from './Model';
import { download, unlessAborted } from './download';
import { assertGlbWithinBudget } from './glbBudget';
import {
  loadMeshoptDecoder,
  needsMeshoptDecoder,
  type MeshoptDecoderLoader,
  type MeshoptDecoderModule,
} from './meshopt';
import type { AuthHeaders, ModelSwitchResult, ProgressCallback } from './types';
import { shadeUntextured } from './shapeShading';

/** Downloaded bytes of a model file, kept per model so showing it again does not download it again. */
export interface ModelSource {
  src: string;
  data: ArrayBuffer;
  isGltf: boolean;
}

export interface ShowOptions {
  onProgress?: ProgressCallback;
  signal?: AbortSignal;
  /** The model's textures still downloading beside its file: it is parsed after they settle. */
  textures?: Promise<unknown>;
}

type ObjParser = { parse(text: string): THREE.Group };
type GltfParser = {
  setMeshoptDecoder?(decoder: MeshoptDecoderModule): unknown;
  parse(
    data: ArrayBuffer,
    path: string,
    onLoad: (gltf: { scene: THREE.Group }) => void,
    onError?: (error: unknown) => void,
  ): void;
};

/** Directory of a model URL: relative resources of a .gltf (buffers, images) resolve against it. */
const resourcePath = (url: string): string => {
  const cut = url.split(/[?#]/)[0] ?? url;
  return cut.slice(0, cut.lastIndexOf('/') + 1);
};

// What is not glTF is read as OBJ only when it begins with a statement, as the upload check requires: a page or random
// bytes would be read as an empty model, or as one of a few broken points.
const OBJ_START = /^\s*(#[^\n]*\n\s*)*[a-z_]+\s/;

/** A file without any geometry is a broken file, not an empty model. */
function assertGeometry(object: THREE.Object3D): void {
  if (new THREE.Box3().setFromObject(object).isEmpty()) throw new Error('No geometry');
}

/** Models out of the scene that stay ready for a return. */
const KEPT_HIDDEN = 2;

/**
 * Model registry and display (ported from the old `core/ModelManager.ts`). Models are registered as lightweight
 * {@link Model}s and downloaded only when shown; one model is in the scene at a time; GLB, glTF and OBJ are told apart
 * by their bytes, not by the URL.
 *
 * Downloads go through `fetch` with the `Authorization` header and an `AbortSignal` (R16), and the bytes are parsed
 * directly. The old manager put them into a `blob:` URL and let the loader fetch that URL again; removing a model
 * revoked the URL, which a load still in flight then failed to read.
 */
export class ModelManager {
  private models: Model[] = [];
  private scene: THREE.Scene | null;
  private currentModel: Model | null = null;
  private readonly modelSourceCache = new Map<string, ModelSource>();
  /** The URL an object was parsed from. */
  private readonly parsedFrom = new WeakMap<THREE.Object3D, string>();
  /** Models with an object, the one shown last first. */
  private recent: Model[] = [];
  /** The host handles failures itself: they are logged at debug level instead of as errors (the landing stage, #295). */
  quiet = false;

  /**
   * Bumped by whatever changes what should be on screen: a new display request or a removal. A display that finishes
   * after its generation is stale must neither add its object to the scene nor overwrite `model.modelLoader`.
   */
  private displayGeneration = 0;
  /** Cancels the download of the display in flight when it becomes stale. */
  private displayAbort: AbortController | null = null;

  /**
   * @param loadDecoder loads the Meshopt decoder for a GLB that uses `EXT_meshopt_compression` (R28); on demand, so a
   *   scene without such a model never downloads or compiles it
   */
  private logError(...args: unknown[]): void {
    if (this.quiet) console.debug(...args);
    else console.error(...args);
  }

  constructor(
    scene: THREE.Scene | null,
    private readonly loadDecoder: MeshoptDecoderLoader = loadMeshoptDecoder,
  ) {
    this.scene = scene;
  }

  setScene(scene: THREE.Scene): void {
    this.scene = scene;
  }

  /**
   * Registers a model, links another question to it, or (no question) replaces its source file. Nothing is downloaded
   * here.
   */
  async loadModel(modelUrl: string, modelId: string, isMainModel: boolean, questionId: string | null): Promise<void> {
    const existing = this.findModel(modelId);
    if (!existing) {
      this.models.push(new Model(modelId, modelUrl, isMainModel, questionId));
    } else if (questionId) {
      existing.addQuestion(questionId);
    } else {
      existing.model = modelUrl;
      existing.clearBaseMaterials();
      // Its object is not the file's any more: parsed anew when shown.
      if (existing.modelLoader) this.parsedFrom.delete(existing.modelLoader);
      this.modelSourceCache.delete(modelId);
    }
  }

  /**
   * Takes a model out of the scene and disposes its GPU resources; it stays registered.
   * A display of any model still in flight is invalidated and its download cancelled.
   */
  async removeModel(modelId: string, disposeObjectFn: (obj: THREE.Object3D) => void): Promise<void> {
    this.invalidateDisplay();
    const model = this.findModel(modelId);
    if (model?.modelLoader) {
      disposeObjectFn(model.modelLoader);
      this.scene?.remove(model.modelLoader);
      model.modelLoader = null;
      model.clearBaseMaterials();
    }
    if (this.currentModel?.id === modelId) this.currentModel = null;
  }

  /** Takes the model on screen off the stage (it stays registered and loaded); a display in flight is over. */
  detachCurrent(): void {
    this.invalidateDisplay();
    if (this.currentModel?.modelLoader) this.scene?.remove(this.currentModel.modelLoader);
    this.currentModel = null;
  }

  /**
   * Forgets a model entirely (registration, downloaded bytes and its textures): the user deleted its file, or a new
   * version replaces it. Call after {@link removeModel}, which takes its object out of the scene. Disposing frees the
   * main and the other textures (area masks) too, not only the map on the material (DEVCR-M2-6 F2).
   */
  forgetModel(modelId: string): void {
    const model = this.findModel(modelId);
    this.removeFromList(modelId);
    model?.dispose();
  }

  /**
   * Shows a model (falls back to the main model when the id is unknown). Downloads and parses it, then adds it to the
   * scene, unless a removal or another display request came in the meantime. The file is downloaded at once and parsed
   * after `textures` settles.
   */
  async showModelById(
    modelId: string,
    centerCameraFn: (model: Model) => void,
    auth: AuthHeaders,
    { onProgress, signal, textures }: ShowOptions = {},
  ): Promise<ModelSwitchResult<Model | null>> {
    const generation = this.invalidateDisplay();
    const abort = new AbortController();
    this.displayAbort = abort;
    const onOuterAbort = () => abort.abort(signal?.reason);
    signal?.addEventListener('abort', onOuterAbort, { once: true });
    if (signal?.aborted) onOuterAbort();

    try {
      const targetModel = this.targetOf(modelId);
      if (!targetModel) return { model: this.currentModel, lastSelectedTextureId: null };

      if (this.currentModel?.modelLoader) this.scene?.remove(this.currentModel.modelLoader);

      const kept = this.keptObject(targetModel);
      const source = kept ? null : await this.getOrCreateModelSource(targetModel, auth, abort.signal, onProgress);
      // How much of them is still to come is not known.
      if (textures) onProgress?.(-1, 'downloading-texture');
      await textures;
      if (generation !== this.displayGeneration) return { model: targetModel, lastSelectedTextureId: null };
      signal?.throwIfAborted(); // cancelled while the textures were waited for

      const loaded = source
        ? await this.parseSource(targetModel, source, { auth, onProgress, signal: abort.signal })
        : this.dressAgain(targetModel, kept!, onProgress);

      // Between the removal above and here the file may have been removed or another model asked for. A stale result
      // must not touch the model: assigning it to modelLoader would replace the object that a newer display already
      // put into the scene, and the scene and the model would then disagree (mishappfrontend#77).
      if (generation !== this.displayGeneration) {
        // Never on the stage: nothing of it is kept.
        discard(loaded, targetModel);
        return { model: targetModel, lastSelectedTextureId: null };
      }

      this.replaceObject(targetModel, loaded);
      shadeUntextured(loaded);
      if (source) this.parsedFrom.set(loaded, source.src);
      this.keepRecent(targetModel);
      if (this.scene) {
        this.scene.add(loaded);
        centerCameraFn(targetModel);
      }
      this.currentModel = targetModel;
      return { model: targetModel, lastSelectedTextureId: null };
    } finally {
      signal?.removeEventListener('abort', onOuterAbort);
      if (this.displayAbort === abort) this.displayAbort = null;
    }
  }

  /** The model asked for, or the main one for an unknown id. */
  private targetOf(modelId: string): Model | null {
    return this.findModel(modelId) ?? this.models.find((m) => m.main) ?? null;
  }

  /** The object the model still has from its current file. */
  private keptObject(model: Model): THREE.Object3D | null {
    const held = model.modelLoader;
    return held && this.parsedFrom.get(held) === model.model ? held : null;
  }

  private parseSource(
    model: Model,
    source: ModelSource,
    { auth, onProgress, signal }: { auth: AuthHeaders; onProgress: ProgressCallback | undefined; signal: AbortSignal },
  ): Promise<THREE.Object3D> {
    return source.isGltf
      ? this.loadGltfModel(model, auth, source, onProgress)
      : this.loadObjModel(model, auth, source, onProgress, signal);
  }

  private replaceObject(model: Model, loaded: THREE.Object3D): void {
    if (model.modelLoader && model.modelLoader !== loaded) {
      // The file was parsed anew (it was replaced), so the previous object is
      // garbage – but its GPU buffers stay in the renderer until disposed (DEVCR-V3 F3).
      this.scene?.remove(model.modelLoader);
      // Only the replaced meshes: the new object's file materials were captured while its main texture was applied
      // and must survive, or removing the main texture would not restore them (DEVCR-V3 H1).
      discard(model.modelLoader, model);
    }
    model.modelLoader = loaded;
  }

  /** The kept object looks as a newly parsed one: the materials of its file, the main texture over them. */
  private dressAgain(model: Model, object: THREE.Object3D, onProgress?: ProgressCallback): THREE.Object3D {
    model.restoreBaseMaterials();
    if (model.loadedMainTexture) model.applyTexture(model.loadedMainTexture);
    onProgress?.(100, 'model-loaded');
    return object;
  }

  /**
   * The model on screen and the {@link KEPT_HIDDEN} left last keep their object and GPU memory. An older one gives both
   * back; its pictures and file stay here, so opening it reads nothing from the server.
   */
  private keepRecent(shown: Model): void {
    this.recent = [shown, ...this.recent.filter((model) => model !== shown && model.modelLoader)];
    for (const model of this.recent.splice(1 + KEPT_HIDDEN)) {
      const object = model.modelLoader!;
      disposeReplacedObject(object, model);
      model.forgetBaseMaterialsOf(object);
      model.modelLoader = null;
      // The GPU copy only: three uploads it again when it is drawn.
      model.loadedMainTexture?.dispose();
      for (const { texture } of model.otherTextures) texture.dispose();
    }
  }

  /** Makes every display in flight stale and cancels its download; returns the new generation. */
  private invalidateDisplay(): number {
    this.displayAbort?.abort();
    this.displayAbort = null;
    return ++this.displayGeneration;
  }

  private async loadObjModel(
    model: Model,
    auth: AuthHeaders,
    source: ModelSource,
    onProgress?: ProgressCallback,
    signal?: AbortSignal,
  ): Promise<THREE.Object3D> {
    onProgress?.(50, 'parsing-model');
    try {
      // A lone CR ends a line for the upload check, but not for OBJLoader.
      const text = new TextDecoder().decode(source.data).replace(/\r\n?/g, '\n');
      const loader = (await this.createObjLoader(auth, signal)) as ObjParser;
      const obj = loader.parse(OBJ_START.test(text) ? text : '');
      assertGeometry(obj);
      this.applyMainTexture(model, obj);
      onProgress?.(100, 'model-loaded');
      return obj;
    } catch (error) {
      if (!signal?.aborted) this.logError('Error loading OBJ model:', error);
      onProgress?.(0, 'error');
      throw error;
    }
  }

  /** Parses GLB/glTF; centres the geometry of the first child like the old viewer did. */
  private async loadGltfModel(
    model: Model,
    auth: AuthHeaders,
    source: ModelSource,
    onProgress?: ProgressCallback,
  ): Promise<THREE.Object3D> {
    onProgress?.(50, 'parsing-model');
    // A GLB that declares more geometry than a tab can hold (an original served unconverted, DEVCR-M3-3 NIT-1) ends
    // in the error state before GLTFLoader allocates anything for it.
    try {
      assertGlbWithinBudget(source.data);
    } catch (error) {
      this.logError('Refusing to parse the GLB model:', error);
      onProgress?.(0, 'error');
      throw error;
    }
    // A decoder added here or below changes what the upload check may refuse (REFUSED_GLB_EXTENSIONS, #605).
    const loader = this.createGltfLoader(auth) as GltfParser;
    if (needsMeshoptDecoder(source.data)) {
      // A decoder that cannot load (offline chunk, CSP blocking wasm) fails this display like a broken file: the
      // viewer shows its error state with retry, nothing crashes.
      try {
        loader.setMeshoptDecoder?.(await this.loadDecoder());
      } catch (error) {
        this.logError('Error loading the Meshopt decoder:', error);
        onProgress?.(0, 'error');
        throw error instanceof Error ? error : new Error(String(error));
      }
    }
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      loader.parse(source.data, resourcePath(source.src), resolve, (error) => {
        this.logError('Error loading GLTF model:', error);
        onProgress?.(0, 'error');
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
    const first = gltf.scene.children[0] as THREE.Mesh | undefined;
    if (first?.geometry) {
      try {
        first.geometry.center();
      } catch (e) {
        this.logError('Error centering GLTF geometry:', e);
      }
    }
    assertGeometry(gltf.scene);
    // glTF counts v from the top of a picture: loaded textures follow it, whether the file has one or not (#677).
    gltf.scene.userData['flipY'] = false;
    this.applyMainTexture(model, gltf.scene);
    onProgress?.(100, 'model-loaded');
    return gltf.scene;
  }

  /**
   * Applies the model's main texture to a freshly parsed object without making it the model's object yet (that
   * happens only once the display is known not to be stale).
   */
  private applyMainTexture(model: Model, object: THREE.Object3D): void {
    if (!model.loadedMainTexture) return;
    const previous = model.modelLoader;
    model.modelLoader = object;
    try {
      model.applyTexture(model.loadedMainTexture);
    } finally {
      model.modelLoader = previous;
    }
  }

  /** Download progress maps to 0–50 %, parsing to 50–100 %. */
  private async fetchModelData(
    modelSrc: string,
    auth: AuthHeaders,
    signal?: AbortSignal,
    onProgress?: ProgressCallback,
  ): Promise<ArrayBuffer> {
    onProgress?.(0, 'preparing');
    return download(modelSrc, auth, signal, (loaded, total) => {
      if (!Number.isFinite(total)) onProgress?.(-1, 'downloading-model');
      else onProgress?.(Math.max(1, Math.min(50, Math.round((loaded / total) * 50))), 'downloading-model');
    });
  }

  private async getOrCreateModelSource(
    model: Model,
    auth: AuthHeaders,
    signal?: AbortSignal,
    onProgress?: ProgressCallback,
  ): Promise<ModelSource> {
    const cached = this.modelSourceCache.get(model.id);
    if (cached && cached.src === model.model) {
      onProgress?.(50, 'cached-model');
      return cached;
    }
    const src = model.model;
    const data = await this.fetchModelData(src, auth, signal, onProgress);
    const prepared: ModelSource = { src, data, isGltf: this.isGltfFormat(data) };
    this.modelSourceCache.set(model.id, prepared);
    return prepared;
  }

  /** GLB magic `glTF`, or JSON with `asset.version`; anything else is treated as OBJ. */
  private isGltfFormat(modelData: ArrayBuffer): boolean {
    const bytes = new Uint8Array(modelData);
    if (bytes.length >= 4 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46) {
      return true;
    }
    const sample = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 2048))).trim();
    return sample.startsWith('{') && sample.includes('"asset"') && sample.includes('"version"');
  }

  /**
   * OBJ has no external resources; the header is set for symmetry with the glTF loader (R16). Loaded on demand: the
   * server serves converted GLB (R28), so most scenes never parse an OBJ. A chunk that fails to download fails this
   * display like a broken file (the error state with retry).
   */
  private async createObjLoader(auth: AuthHeaders, signal?: AbortSignal): Promise<ObjParser> {
    // Cancelled while the code is on its way (#808); what is processed by then is drawn after all.
    const code = await unlessAborted(import('../onDemand'), signal?.aborted ? undefined : signal);
    if (code === 'aborted') throw signal!.reason;
    const loader = new code.OBJLoader();
    loader.setRequestHeader(auth);
    return loader;
  }

  /** External resources of a .gltf (buffers, images) are fetched by the loader itself, with the same header (R16). */
  private createGltfLoader(auth: AuthHeaders): GltfParser {
    const loader = new GLTFLoader();
    loader.setRequestHeader(auth);
    return loader;
  }

  findModel(modelId: string): Model | null {
    return this.models.find((m) => m.id === modelId) ?? null;
  }

  getCurrentModel(): Model | null {
    return this.currentModel;
  }

  getAllModels(): Model[] {
    return this.models;
  }

  /** Drops a model from the registry together with its downloaded bytes (no GPU cleanup; see removeModel). */
  removeFromList(modelId: string): void {
    const index = this.models.findIndex((m) => m.id === modelId);
    if (index !== -1) this.models.splice(index, 1);
    this.modelSourceCache.delete(modelId);
  }

  /** Disposes every model, cancels a display in flight and empties the registry. */
  clear(): void {
    this.invalidateDisplay();
    this.models.forEach((model) => model.dispose());
    this.models = [];
    this.recent = [];
    this.currentModel = null;
    this.modelSourceCache.clear();
  }
}

/** Frees an object that is not the model's, with what was remembered of its file materials. */
function discard(object: THREE.Object3D, model: Model): void {
  disposeReplacedObject(object, model);
  model.forgetBaseMaterialsOf(object);
}

/**
 * Frees the geometries, materials and file textures of an object that a new parse replaced. Textures the model owns
 * (main and other textures, applied to the old materials too) stay: the new object shows them.
 */
function disposeReplacedObject(object: THREE.Object3D, model: Model): void {
  const owned = new Set<THREE.Texture>(model.otherTextures.map((t) => t.texture));
  if (model.loadedMainTexture) owned.add(model.loadedMainTexture);
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    for (const material of (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) as THREE.Material[]) {
      for (const value of Object.values(material)) {
        const texture = value as THREE.Texture | null;
        if (texture?.isTexture && !owned.has(texture)) texture.dispose();
      }
      material.dispose();
    }
  });
}
