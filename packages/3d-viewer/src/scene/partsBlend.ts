// #455: the areas texture over the main texture ("průhledná proti hlavní textuře"). ThreeJSScene loads this module on
// demand (a chunk of its own) the first time the user picks that mode, so a scene that never shows it (quizzes, the
// chapter reader, the landing stage, the detail in the default mode) neither downloads it nor compiles its shader.
import * as THREE from 'three';
import type { Model } from './Model';
import type { PickArea } from './types';
import type { PartsCoverRequest, PartsCoverResponse } from './partsKey';

/** Uniforms of one patched material (shared with its compiled shader, so a change needs no recompile). */
interface BlendUniforms {
  mishPartsBlend: { value: boolean };
  mishMainMap: { value: THREE.Texture | null };
}

/** Patched materials and their uniforms; not in `userData`, which `Material.clone` copies through JSON. */
const patched = new WeakMap<THREE.Material, BlendUniforms>();

/** Inserted after `map_pars_fragment`. */
export const PARTS_BLEND_PARS = /* glsl */ `
uniform bool mishPartsBlend;
uniform sampler2D mishMainMap;
`;

/**
 * Replaces `map_fragment` (without the video-texture decode, which a model's texture never needs). Blending, the map is
 * the premultiplied coverage texture (./partsKey.ts): `rgb + (1 − a) · main`. Otherwise the map is drawn as it is.
 */
export const PARTS_BLEND_MAP = /* glsl */ `
#ifdef USE_MAP
	vec4 sampledDiffuseColor = texture2D( map, vMapUv );
	if ( mishPartsBlend ) sampledDiffuseColor = vec4( sampledDiffuseColor.rgb + ( 1.0 - sampledDiffuseColor.a ) * texture2D( mishMainMap, vMapUv ).rgb, 1.0 );
	diffuseColor *= sampledDiffuseColor;
#endif
`;

/** Patches a model material once: one recompile, after which the mode is only a uniform. */
function patch(material: THREE.MeshStandardMaterial): BlendUniforms {
  const known = patched.get(material);
  if (known) return known;
  const own: BlendUniforms = { mishPartsBlend: { value: false }, mishMainMap: { value: null } };
  patched.set(material, own);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, own);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_pars_fragment>', `#include <map_pars_fragment>\n${PARTS_BLEND_PARS}`)
      .replace('#include <map_fragment>', PARTS_BLEND_MAP);
  };
  material.customProgramCacheKey = () => 'mish-parts-blend';
  material.needsUpdate = true;
  return own;
}

/** A patched material back to the plain shader (after a compile error). */
function unpatch(material: THREE.Material): void {
  if (!patched.delete(material)) return;
  material.onBeforeCompile = THREE.Material.prototype.onBeforeCompile;
  material.customProgramCacheKey = THREE.Material.prototype.customProgramCacheKey;
  material.needsUpdate = true;
}

/** Whether a material is patched and blends now (tests, diagnostics). */
export function partsBlendState(material: THREE.Material): { blend: boolean; main: THREE.Texture | null } | null {
  const uniforms = patched.get(material);
  return uniforms ? { blend: uniforms.mishPartsBlend.value, main: uniforms.mishMainMap.value } : null;
}

/** The materials of the meshes under `root`. */
function materials(root: THREE.Object3D): THREE.Material[] {
  const found: THREE.Material[] = [];
  root.traverse((child) => {
    const material = (child as THREE.Mesh).material;
    if (material) found.push(...(Array.isArray(material) ? material : [material]));
  });
  return found;
}

/** The main texture samples the surface like the areas texture (the same UVs, `vMapUv`): same flip and wrapping. */
function align(texture: THREE.Texture, to: THREE.Texture): void {
  if (texture.flipY === to.flipY && texture.wrapS === to.wrapS && texture.wrapT === to.wrapT) return;
  texture.flipY = to.flipY;
  texture.wrapS = to.wrapS;
  texture.wrapT = to.wrapT;
  texture.needsUpdate = true;
}

type SizedImage = CanvasImageSource & { width: number; height: number; data?: ArrayLike<number> };

/** RGBA bytes of an image on the main thread (the fallback where a worker has no OffscreenCanvas). */
function readPixels(image: SizedImage): ArrayBuffer {
  if (image.data) return new Uint8ClampedArray(image.data).buffer;
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d')!;
  context.imageSmoothingEnabled = false;
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height).data.buffer as ArrayBuffer;
}

/** How long a keying may take: as long as a highlight (`MASK_TIMEOUT_MS`, the same worker; a test keeps them equal). */
export const PARTS_TIMEOUT_MS = 15_000;

/** Why one areas texture cannot be shown over the main texture (no CSV for it, or one that does not describe it). */
const UNAVAILABLE: ReadonlySet<string> = new Set(['no-palette', 'palette-mismatch']);

/** One request to a fresh worker; the worker ends with the answer, an error or the timeout. */
function ask(
  startWorker: () => Worker,
  request: PartsCoverRequest,
  transfer: Transferable[],
): Promise<PartsCoverResponse> {
  return new Promise((resolve, reject) => {
    const worker = startWorker();
    const end = (settle: () => void) => {
      clearTimeout(timer);
      worker.terminate();
      settle();
    };
    const timer = setTimeout(() => end(() => reject(new Error('keying timed out'))), PARTS_TIMEOUT_MS);
    worker.onmessage = (event: MessageEvent<PartsCoverResponse>) => end(() => resolve(event.data));
    worker.onerror = (event) => end(() => reject(event));
    worker.postMessage(request, transfer);
  });
}

/**
 * The premultiplied coverage bytes of an areas texture with the area colours of its CSV, keyed in the mask worker: the
 * image goes there as an `ImageBitmap` (decoded off the main thread too); without `createImageBitmap` or an
 * OffscreenCanvas in the worker (`no-canvas`) the bytes are read here and sent. No area colour: `no-palette` at once.
 */
async function coverBytes(
  startWorker: () => Worker,
  image: SizedImage,
  palette: readonly string[],
): Promise<Uint8Array> {
  if (!palette.length) throw new Error('no-palette');
  const { width, height } = image;
  let answer: PartsCoverResponse | null = null;
  if (!image.data && typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(image, { premultiplyAlpha: 'none' });
    answer = await ask(startWorker, { kind: 'parts-cover', width, height, palette, bitmap }, [bitmap]);
  }
  if (!answer || ('error' in answer && answer.error === 'no-canvas')) {
    const data = readPixels(image);
    answer = await ask(startWorker, { kind: 'parts-cover', width, height, palette, data }, [data]);
  }
  if ('error' in answer) throw new Error(answer.error);
  return new Uint8Array(answer.data);
}

export interface PartsBlendOptions {
  /** What the scene shows now: read on every sync (also when a coverage texture arrives later). */
  state: () => { model: Model | null; over: boolean; partsId: string | null };
  /** The worker that keys an areas texture: the mask worker (a fresh one per keying). */
  startWorker: () => Worker;
  /**
   * Every area of the host (its texture and colour, from the CSVs): an areas texture is un-mixed to the colours of its
   * own. None (no CSV), or none that describes the texture: it cannot be shown over the main texture (`fallback`).
   */
  areas?: (() => readonly PickArea[]) | undefined;
  /** The scene's renderer, once it has one (the code may arrive before the scene's `init`). */
  renderer: () => THREE.WebGLRenderer | null;
  /** Draw a frame (a coverage texture arrived). */
  render: () => void;
  /**
   * Over the main texture cannot be shown (keying failed or timed out, the shader did not compile): the scene's mode
   * becomes "as it is"; the blend then puts the materials back and frees what the mode held.
   */
  fallback: () => void;
  /**
   * The areas texture `textureId` of model `modelId` has no area colours, or none of `palette` (its CSV's) describe it
   * (`no-palette`, `palette-mismatch`): it stays as it is; the mode stays, so another areas texture is still shown over
   * the main one.
   */
  unavailable?: ((modelId: string, textureId: string, palette: readonly string[]) => void) | undefined;
}

/** A keying of one areas texture: `cover` once it arrived. The object is the request's token. */
interface Keying {
  cover: THREE.DataTexture | null;
  /** The area colours it was keyed with (another CSV, as in a form's preview, keys it again). */
  palette: string;
  /** Settles once the worker has answered. */
  done?: Promise<void>;
}

/**
 * The blend of one scene. Over the main texture, the shown areas texture's map is swapped for its premultiplied
 * coverage texture, keyed once in the worker (the areas texture shows as it is until then).
 *
 * The blend owns the coverage: it keeps its bytes (4 B a texel), so anyone may free its GPU copy – the model when a
 * highlight or the main texture replaces it, a lost WebGL context – and three uploads it again from them when it is
 * drawn again; nothing is keyed again. It is dropped (bytes and GPU copy) only by the blend: another areas texture
 * chosen, back to "as it is", the model gone, the blend disposed. It is kept while the main texture or a highlight
 * shows meanwhile. A keying that is no longer the current one (the mode toggled meanwhile) is ignored.
 *
 * The areas texture's own GPU copy is freed while its coverage is drawn (its image stays: picking and highlights read
 * it), so on the GPU the mode costs the main texture and nothing else. Back to "as it is", the maps are the areas
 * textures again (the GPU uploads them again) and the main texture's GPU copy is freed unless a material shows it. As it
 * is, a patched material draws its map exactly like the plain shader.
 */
export function createPartsBlend(options: PartsBlendOptions) {
  /** The keying per areas texture; the areas texture of each coverage (also of a dropped one still on a material). */
  const keyings = new Map<THREE.Texture, Keying>();
  const sources = new WeakMap<THREE.Texture, THREE.Texture>();
  /** The areas texture about to take the shown one's place: its coverage is kept before it is in the model. */
  let incoming: THREE.Texture | null = null;
  let broken = false;
  let disposed = false;
  /** The renderer whose shader errors the blend watches, and the handler it had before. */
  let watched: THREE.WebGLRenderer | null = null;
  let previousOnShaderError: THREE.WebGLRenderer['debug']['onShaderError'] = null;

  /** A shader error of our program (not of any other): back to the plain shader and "as it is". */
  function watch(): void {
    const renderer = options.renderer();
    if (watched || !renderer) return;
    watched = renderer;
    previousOnShaderError = renderer.debug.onShaderError;
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
      if (previousOnShaderError) previousOnShaderError(gl, program, vertex, fragment);
      else console.error('THREE.WebGLProgram: shader error', gl.getShaderInfoLog(fragment));
      if (broken || !gl.getShaderSource(fragment)?.includes('mishMainMap')) return;
      // During a render: the materials go back to the plain shader for the next frame.
      broken = true;
      queueMicrotask(() => {
        const model = options.state().model;
        if (model?.modelLoader) for (const material of materials(model.modelLoader)) unpatch(material);
        options.fallback();
        sync(true);
        options.render();
      });
    };
  }

  /** Drops a coverage: its GPU copy and its bytes (a hidden model's material may still hold the object). */
  function drop(texture: THREE.Texture): void {
    const cover = keyings.get(texture)?.cover;
    keyings.delete(texture);
    if (!cover) return;
    cover.dispose();
    cover.image = { data: null, width: cover.image.width, height: cover.image.height } as never;
  }

  function coverOf(parts: THREE.Texture, partsId: string): THREE.DataTexture | null {
    const palette = (options.areas?.() ?? []).filter((area) => area.textureId === partsId).map((area) => area.color);
    const known = keyings.get(parts);
    if (known?.palette === String(palette)) return known.cover;
    if (known) drop(parts);
    const keying: Keying = { cover: null, palette: String(palette) };
    keyings.set(parts, keying);
    const image = parts.image as SizedImage | null;
    if (!image?.width) return null;
    const current = () => !disposed && keyings.get(parts) === keying;
    const modelId = options.state().model?.id;
    keying.done = coverBytes(options.startWorker, image, palette).then(
      (bytes) => {
        if (!current()) return;
        const cover = new THREE.DataTexture(bytes, image.width, image.height, THREE.RGBAFormat);
        cover.colorSpace = THREE.SRGBColorSpace;
        cover.generateMipmaps = true;
        cover.minFilter = THREE.LinearMipmapLinearFilter;
        cover.magFilter = THREE.LinearFilter;
        cover.anisotropy = parts.anisotropy;
        // It samples like the areas texture (the same UVs).
        cover.flipY = parts.flipY;
        cover.wrapS = parts.wrapS;
        cover.wrapT = parts.wrapT;
        cover.matrixAutoUpdate = parts.matrixAutoUpdate;
        cover.matrix.copy(parts.matrix);
        cover.repeat.copy(parts.repeat);
        cover.offset.copy(parts.offset);
        cover.rotation = parts.rotation;
        cover.center.copy(parts.center);
        cover.needsUpdate = true;
        keying.cover = cover;
        sources.set(cover, parts);
        sync();
        options.render();
      },
      (error: unknown) => {
        console.warn('Areas texture over the main texture failed:', error);
        if (!current()) return;
        if (error instanceof Error && UNAVAILABLE.has(error.message)) {
          // This texture only (its keying stays, without a coverage: it is not keyed again while it is kept).
          if (modelId) options.unavailable?.(modelId, partsId, palette);
          return;
        }
        keyings.delete(parts);
        options.fallback();
        sync(true);
      },
    );
    return null;
  }

  /** Brings the materials of the model on screen to the mode; `release` = back to as it is (free what it held). */
  function sync(release?: boolean): void {
    watch();
    const { model, over: wanted, partsId } = options.state();
    const root = model?.modelLoader;
    const over = wanted && !broken;
    // Chosen again after a shader error: still as it is, and the scene says so again.
    if (wanted && broken) options.fallback();
    const main = model?.loadedMainTexture ?? null;
    const parts = over && main && partsId ? (model?.getOtherTexture(partsId)?.texture ?? null) : null;
    const cover = parts && partsId ? coverOf(parts, partsId) : null;
    if (root) {
      for (const material of materials(root)) {
        if (!(material instanceof THREE.MeshStandardMaterial)) continue;
        const map = material.map;
        const source = map ? sources.get(map) : undefined;
        const blend = !!cover && (map === parts || map === cover);
        if (blend && parts && main) {
          const uniforms = patch(material);
          if (map !== cover) {
            material.map = cover;
            // The areas texture is not drawn while its coverage is: its GPU copy goes (its image stays for picking).
            parts.dispose();
          }
          align(main, parts);
          uniforms.mishPartsBlend.value = true;
          uniforms.mishMainMap.value = main;
          continue;
        }
        // Not blending: a coverage texture left as the map goes back to its areas texture.
        if (source) material.map = source;
        const uniforms = patched.get(material);
        if (uniforms) {
          uniforms.mishPartsBlend.value = false;
          uniforms.mishMainMap.value = null;
        }
      }
    }
    // Kept: the chosen areas texture's coverage (also while a highlight shows), or every one of this model's while its
    // main texture shows (no areas texture chosen); nothing when back to as it is or the model is gone.
    const chosen = partsId ? model?.getOtherTexture(partsId)?.texture : undefined;
    // Arrived: from now on it is kept or dropped like any other.
    if (model?.otherTextures.some((other) => other.texture === incoming)) incoming = null;
    for (const texture of [...keyings.keys()]) {
      const ofModel = !!model?.otherTextures.some((other) => other.texture === texture);
      if (texture === incoming && wanted && !release) continue;
      if (release || !wanted || !ofModel || (chosen ? texture !== chosen : !!partsId)) drop(texture);
    }
    if (release && root && main && !materials(root).some((m) => (m as THREE.MeshStandardMaterial).map === main))
      main.dispose();
  }

  /**
   * Keys `next`, a new file of the areas texture `partsId`, when that one is drawn over the main texture, so that the
   * two can change places with no frame between (#805).
   */
  async function prepare(next: THREE.Texture, partsId: string, signal: AbortSignal): Promise<void> {
    const { over, partsId: chosen } = options.state();
    if (!over || broken || partsId !== chosen || signal.aborted) return;
    incoming = next;
    coverOf(next, partsId);
    // A load given up waits no longer: the worker may take seconds, and the queue waits for this.
    await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true });
      void Promise.resolve(keyings.get(next)?.done).then(resolve);
    });
    if (!signal.aborted) return;
    incoming = null;
    drop(next);
  }

  return {
    sync,
    prepare,
    /** The areas texture a coverage was made of. */
    sourceOf: (map: THREE.Texture) => sources.get(map),
    dispose(): void {
      disposed = true;
      for (const texture of [...keyings.keys()]) drop(texture);
      if (watched) watched.debug.onShaderError = previousOnShaderError;
    },
  };
}

export type PartsBlend = ReturnType<typeof createPartsBlend>;
