import * as THREE from 'three';
import { fitAreaIndex, type AreaIndexImage } from './areaIndex';
import type { UvSampling } from './uvSampling';
import type { Vec3 } from './vec3';
import {
  decodeAreaIdImage,
  distanceToEdge,
  MIN_REGION_RADIUS_PX,
  NO_AREA_ID,
  surfaceNormal,
  unproject,
  visibleRegions,
  type AreaIdImage,
  type PassCamera,
  type VisibleRegion,
} from './areaRegions';

/**
 * The area-ID pass (#453): the model drawn once into an offscreen image in which every pixel holds the number of the
 * area its surface shows (from the texture's area-index image, built in the worker next to the anchors) and that
 * surface's distance from the camera. Read back and analysed on the main thread (areaRegions.ts), it tells per area
 * whether any of it is visible in the current view, how large the visible part is and which of its pixels lies
 * deepest inside it – where the area's label dot goes – and, from the depth, the point of the model under that pixel.
 * It replaces the per-point occlusion test of #286 (DepthProbe): whatever is hidden behind another part of the model
 * simply has no pixel.
 *
 * Reusable on purpose (#454 labels outside the model's outline, #455 a parts texture over the main texture): a
 * {@link AreaIdResult} keeps the decoded image per layer (`ids`, `depth`), the regions (size, bounds, deepest pixel)
 * and the pass's camera, and has helpers for the coverage of the model (`covered`) and for going back to the model's
 * surface (`pointAt`, `normalAt`).
 *
 * Cost: one draw of the model per layer (texture) with a trivial shader, one read of `width · height · 4` bytes and
 * three linear passes over the image. The image is the canvas's size in CSS pixels up to {@link MAX_PASS_PIXELS},
 * above that it is scaled down (the label of a region needs a few pixels, not the screen's resolution). The caller
 * runs it only while the camera rests (CalloutTracker: after 120 ms of rest, at most every 250 ms), never while it moves.
 */

/** Largest image of the pass (pixels); a larger canvas is drawn scaled down to this many. */
export const MAX_PASS_PIXELS = 640 * 400;
/** The asynchronous read gives up after this long (a driver whose fence never signals): the caller falls back then. */
export const PASS_READ_TIMEOUT_MS = 1500;

/** One texture's areas: its area-index image and how the model's UVs sample it. */
export interface AreaIdLayer {
  index: AreaIndexImage;
  sampling: UvSampling;
}

/** One layer's image and regions. */
export interface AreaIdLayerResult {
  /** `keys[id − 1]` is the area of number `id`. */
  keys: readonly string[];
  image: AreaIdImage;
  /** Every id in the image except the background (areas, and {@link NO_AREA_ID} for the bare surface). */
  regions: ReadonlyMap<number, VisibleRegion>;
}

export interface AreaIdResult {
  /** Size of the pass's image in its own pixels. */
  width: number;
  height: number;
  /** Size of the canvas in CSS pixels; an image pixel is `cssWidth / width` CSS pixels wide. */
  cssWidth: number;
  cssHeight: number;
  camera: PassCamera;
  layers: readonly AreaIdLayerResult[];
  /** Milliseconds: drawing, reading back, analysing (all layers). */
  timings: { draw: number; read: number; analyse: number };
}

/** An area seen in the pass: where its dot goes (CSS pixels and the point on the model) and how large its part is. */
export interface VisibleArea {
  key: string;
  /** The deepest pixel of the visible part, in CSS pixels from the canvas's top left. */
  x: number;
  y: number;
  /** Its distance from the visible part's edge, in CSS pixels. */
  radius: number;
  /** Pixels of the pass showing the area. */
  pixels: number;
  /** The point of the model's surface under that pixel (world space). */
  point: Vec3;
  /** The surface's normal there, from the depth around it (towards the camera); `null` where it cannot be told. */
  normal: Vec3 | null;
}

/** The image size of the pass for a canvas of `width` × `height` CSS pixels (at most `maxPixels` pixels). */
export function passSize(width: number, height: number, maxPixels = MAX_PASS_PIXELS) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (w * h <= maxPixels) return { width: w, height: h };
  const s = Math.sqrt(maxPixels / (w * h));
  return { width: Math.max(1, Math.floor(w * s)), height: Math.max(1, Math.floor(h * s)) };
}

/** Is the model there, at pixel (x, y) of the pass's image (rows from the top)? */
export function covered(result: AreaIdResult, x: number, y: number): boolean {
  const image = result.layers[0]?.image;
  return !!image && x >= 0 && y >= 0 && x < image.width && y < image.height && image.ids[y * image.width + x] !== 0;
}

/**
 * The areas of every layer whose visible part is not a sliver: their deepest pixel at least `minRadius` CSS pixels from
 * the part's edge ({@link MIN_REGION_RADIUS_PX}). An area in two layers keeps the first. The area `keep` (the selected
 * one) is kept whenever it shows at all: its label never vanishes as a sliver.
 */
export function visibleAreas(
  result: AreaIdResult,
  minRadius = MIN_REGION_RADIUS_PX,
  keep: string | null = null,
): Map<string, VisibleArea> {
  const sx = result.cssWidth / result.width;
  const sy = result.cssHeight / result.height;
  const out = new Map<string, VisibleArea>();
  for (const layer of result.layers)
    for (const region of layer.regions.values()) {
      const key = layer.keys[region.id - 1];
      if (region.id === NO_AREA_ID || key === undefined || out.has(key)) continue;
      const radius = region.radius * Math.min(sx, sy);
      if (radius < minRadius && key !== keep) continue;
      const point = unproject(layer.image, result.camera, region.x, region.y);
      if (!point) continue;
      out.set(key, {
        key,
        x: (region.x + 0.5) * sx,
        y: (region.y + 0.5) * sy,
        radius,
        pixels: region.pixels,
        point,
        normal: surfaceNormal(layer.image, result.camera, region.x, region.y, Math.max(1, region.radius / 2)),
      });
    }
  return out;
}

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];

const vertexShader = /* glsl */ `
uniform mat3 uvMatrix;
varying vec2 vAreaUv;
varying float vViewDistance;
void main() {
  vAreaUv = (uvMatrix * vec3(uv, 1.0)).xy;
  vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
  vViewDistance = -viewPosition.z;
  gl_Position = projectionMatrix * viewPosition;
}
`;

const fragmentShader = /* glsl */ `
uniform sampler2D areaIndex;
uniform bool flipY;
uniform float cameraNear;
uniform float cameraFar;
varying vec2 vAreaUv;
varying float vViewDistance;
void main() {
#ifdef NO_UV
  float id = 65535.0;
#else
  vec4 texel = texture2D(areaIndex, vec2(vAreaUv.x, flipY ? 1.0 - vAreaUv.y : vAreaUv.y));
  float id = floor(texel.r * 255.0 + 0.5) + 256.0 * floor(texel.g * 255.0 + 0.5);
  if (id < 0.5) id = 65535.0;
#endif
  float depth = clamp((vViewDistance - cameraNear) / (cameraFar - cameraNear), 0.0, 1.0);
  float q = floor(depth * 65535.0 + 0.5);
  float qHigh = floor(q / 256.0);
  float idHigh = floor(id / 256.0);
  gl_FragColor = vec4((id - idHigh * 256.0) / 255.0, idHigh / 255.0, qHigh / 255.0, (q - qHigh * 256.0) / 255.0);
}
`;

const wrapOf = (repeat: boolean, mirror?: boolean) => {
  if (mirror) return THREE.MirroredRepeatWrapping;
  return repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
};

export class AreaIdPass {
  private target: THREE.WebGLRenderTarget | null = null;
  private layers: { layer: AreaIdLayer; texture: THREE.DataTexture }[] = [];
  /** Per side of the source material and per "has texture coordinates": the pass's materials, made on first use. */
  private readonly materials = new Map<string, THREE.ShaderMaterial>();
  private readonly clear = new THREE.Color();
  private warned = false;
  private disposed = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly options: { maxPixels?: number } = {},
  ) {}

  /** The textures whose areas the pass shows (one draw each); their GPU textures replace the previous ones. */
  setLayers(layers: readonly AreaIdLayer[]): void {
    for (const { texture } of this.layers) texture.dispose();
    const max = this.renderer.capabilities?.maxTextureSize ?? Number.POSITIVE_INFINITY;
    this.layers = layers.map((layer) => {
      const { sampling } = layer;
      const index = fitAreaIndex(layer.index, max);
      const texture = new THREE.DataTexture(
        index.data,
        index.width,
        index.height,
        index.channels === 1 ? THREE.RedFormat : THREE.RGFormat,
        THREE.UnsignedByteType,
      );
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.generateMipmaps = false;
      texture.flipY = false;
      texture.unpackAlignment = 1;
      texture.wrapS = wrapOf(sampling.wrapU, sampling.mirrorU);
      texture.wrapT = wrapOf(sampling.wrapV, sampling.mirrorV);
      texture.needsUpdate = true;
      return { layer, texture };
    });
  }

  get layerCount(): number {
    return this.layers.length;
  }

  /**
   * Draws and reads the pass for `camera` and the model under `root`, sized for a canvas of `css` CSS pixels.
   * `null`: no layers, no WebGL read, the pass failed or was disposed (the caller falls back to the anchors).
   */
  async run(
    camera: THREE.PerspectiveCamera,
    root: THREE.Object3D,
    css: { width: number; height: number },
  ): Promise<AreaIdResult | null> {
    const renderer = this.renderer;
    if (this.disposed || !this.layers.length || css.width <= 0 || css.height <= 0) return null;
    if (typeof renderer.readRenderTargetPixels !== 'function') return null;
    const started = performance.now();
    try {
      const { width, height } = passSize(css.width, css.height, this.options.maxPixels);
      if (!this.target || this.target.width !== width || this.target.height !== height) {
        this.target?.dispose();
        this.target = new THREE.WebGLRenderTarget(width, height, {
          magFilter: THREE.NearestFilter,
          minFilter: THREE.NearestFilter,
          depthBuffer: true,
          stencilBuffer: false,
          generateMipmaps: false,
        });
      }
      camera.updateMatrixWorld();
      const passCamera: PassCamera = {
        projectionInverse: camera.projectionMatrixInverse.elements.slice(),
        matrixWorld: camera.matrixWorld.elements.slice(),
        near: camera.near,
        far: camera.far,
      };
      const timings = { draw: 0, read: 0, analyse: 0 };
      const layers: AreaIdLayerResult[] = [];
      for (const { layer, texture } of this.layers) {
        const drawn = performance.now();
        this.draw(camera, root, texture, layer.sampling);
        const read = performance.now();
        timings.draw += read - drawn;
        const rgba = new Uint8Array(width * height * 4);
        await this.read(width, height, rgba);
        if (this.disposed) return null;
        const analysed = performance.now();
        timings.read += analysed - read;
        const image = decodeAreaIdImage(rgba, width, height);
        const regions = visibleRegions(image, distanceToEdge(image.ids, width, height));
        layers.push({ keys: layer.index.keys, image, regions });
        timings.analyse += performance.now() - analysed;
      }
      measure('mish:area-id-pass', started);
      return { width, height, cssWidth: css.width, cssHeight: css.height, camera: passCamera, layers, timings };
    } catch (error) {
      if (!this.disposed && !this.warned) console.warn('Area callouts: the area-ID pass failed:', error);
      this.warned = true;
      return null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.target?.dispose();
    this.target = null;
    for (const { texture } of this.layers) texture.dispose();
    this.layers = [];
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
  }

  private material(side: THREE.Side, hasUv: boolean): THREE.ShaderMaterial {
    const name = `${side}:${hasUv}`;
    let material = this.materials.get(name);
    if (!material) {
      material = new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader,
        defines: hasUv ? {} : { NO_UV: '' },
        uniforms: {
          areaIndex: { value: null },
          flipY: { value: false },
          uvMatrix: { value: IDENTITY },
          cameraNear: { value: 0.1 },
          cameraFar: { value: 100 },
        },
        side,
        blending: THREE.NoBlending,
        transparent: false,
        depthTest: true,
        depthWrite: true,
      });
      this.materials.set(name, material);
    }
    return material;
  }

  /**
   * Draws the model with the pass's materials into the target; the meshes' materials and the renderer's state are put
   * back. Every visible mesh under `root` takes part with its own material's side; morph targets and skinning are not
   * applied (the viewer's models are static scans).
   */
  private draw(
    camera: THREE.PerspectiveCamera,
    root: THREE.Object3D,
    texture: THREE.DataTexture,
    sampling: UvSampling,
  ) {
    const { renderer, target } = this;
    const swapped: { mesh: THREE.Mesh; material: THREE.Mesh['material'] }[] = [];
    const previous = {
      target: renderer.getRenderTarget(),
      alpha: renderer.getClearAlpha(),
      color: renderer.getClearColor(this.clear).clone(),
    };
    try {
      root.traverseVisible((child) => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh) return;
        const source = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        const material = this.material(source?.side ?? THREE.FrontSide, !!mesh.geometry.attributes['uv']);
        material.uniforms['areaIndex']!.value = texture;
        material.uniforms['flipY']!.value = sampling.flipY;
        material.uniforms['uvMatrix']!.value = sampling.matrix ?? IDENTITY;
        material.uniforms['cameraNear']!.value = camera.near;
        material.uniforms['cameraFar']!.value = camera.far;
        swapped.push({ mesh, material: mesh.material });
        mesh.material = material;
      });
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(root, camera);
    } finally {
      for (const { mesh, material } of swapped) mesh.material = material;
      renderer.setRenderTarget(previous.target);
      renderer.setClearColor(previous.color, previous.alpha);
    }
  }

  /** Reads the target back without stalling the main thread where three can (a pixel buffer and a fence). */
  private async read(width: number, height: number, into: Uint8Array): Promise<void> {
    const renderer = this.renderer;
    if (typeof renderer.readRenderTargetPixelsAsync === 'function') {
      await withTimeout(
        renderer.readRenderTargetPixelsAsync(this.target!, 0, 0, width, height, into),
        PASS_READ_TIMEOUT_MS,
      );
      return;
    }
    renderer.readRenderTargetPixels(this.target!, 0, 0, width, height, into);
  }
}

/** A performance measure from `start` to now (for the browser's profiler and the bench script), where there is one. */
function measure(name: string, start: number): void {
  if (typeof performance.measure === 'function') performance.measure(name, { start, end: performance.now() });
}

/** `promise`, or a rejection when it has not settled in `ms` (the late result is ignored). */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the area-ID image was not read within ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
