import * as THREE from 'three';

/**
 * Is a point of the model hidden behind another part of it? (#286, the area callouts.) Answered on the GPU: the model
 * is drawn once into a small render target with packed depth, and the depth under each point is read back and compared
 * with the point's own. One draw and one read of a few hundred kilobytes replace a ray per point against every triangle
 * (a CPU ray over a 2 million triangle model took more than half a second for twelve points).
 */

/** Longest side of the depth image in pixels: coarse enough to read back in a moment, fine enough for a callout dot. */
export const DEPTH_IMAGE_SIDE = 256;
/** Share of the model's radius a surface in front of the point may be before the point counts as hidden (its own surface). */
const SELF_SHARE = 0.03;
/** The asynchronous read gives up after this long (a driver whose fence never signals): nothing is hidden then. */
export const READ_TIMEOUT_MS = 1500;
/** Window depth at or above this is the empty background of the depth image. */
const BACKGROUND = 0.9999;

/** A point in normalised device coordinates and its distance from the camera along the view axis. */
export interface ProbePoint {
  x: number;
  y: number;
  distance: number;
}

/**
 * Window depth (0 near … 1 far) of one pixel packed by `MeshDepthMaterial` with `RGBADepthPacking`, as bytes: three's
 * `unpackRGBAToDepth` (`UnpackFactors4`, three r17x and later: red holds the most significant bits). DepthProbe.test.ts
 * compares this with three's own shader chunk, so a changed packing fails there instead of hiding every callout.
 */
export function unpackDepth(r: number, g: number, b: number, a: number): number {
  const downscale = 255 / 256;
  return downscale * (r / 255 + g / 255 / 256 + b / 255 / 65536) + a / 255 / 16777216;
}

/** Distance along the view axis of a window depth of a perspective camera. */
export const linearDistance = (depth: number, near: number, far: number) => (near * far) / (far - depth * (far - near));

/**
 * Which points are hidden, from the depth image (`width` × `height` RGBA bytes, row 0 at the bottom): a point is hidden
 * when every pixel of its 3 × 3 neighbourhood shows a surface in front of it by more than `tolerance` (the nearest
 * neighbour alone would call a point at the edge of a silhouette hidden).
 */
export function hiddenInDepthImage(
  image: ArrayLike<number>,
  width: number,
  height: number,
  points: readonly ProbePoint[],
  camera: { near: number; far: number },
  tolerance: number,
): boolean[] {
  return points.map((point) => {
    const px = Math.floor(((point.x + 1) / 2) * width);
    const py = Math.floor(((point.y + 1) / 2) * height);
    let farthest = 0;
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const x = Math.min(width - 1, Math.max(0, px + dx));
        const y = Math.min(height - 1, Math.max(0, py + dy));
        const at = (y * width + x) * 4;
        const depth = unpackDepth(image[at]!, image[at + 1]!, image[at + 2]!, image[at + 3]!);
        // The farthest surface of the neighbourhood decides: background counts as infinitely far.
        farthest = Math.max(farthest, depth >= BACKGROUND ? Infinity : linearDistance(depth, camera.near, camera.far));
      }
    return farthest < point.distance - tolerance;
  });
}

export class DepthProbe {
  private target: THREE.WebGLRenderTarget | null = null;
  private readonly material = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  private readonly clear = new THREE.Color();
  private readonly scratch = new THREE.Vector3();
  private warned = false;
  private disposed = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
  ) {}

  /**
   * `radius`: of the model, the scale of the tolerance. Without WebGL support or after a failure nothing is hidden.
   * Reads the image back synchronously (a stall until the GPU is done): the fallback of {@link hiddenAsync}.
   */
  hidden(camera: THREE.PerspectiveCamera, points: readonly THREE.Vector3[], radius: number): boolean[] {
    const none = points.map(() => false);
    if (!points.length || typeof this.renderer.readRenderTargetPixels !== 'function') return none;
    try {
      const shot = this.render(camera, points);
      const image = new Uint8Array(shot.width * shot.height * 4);
      this.renderer.readRenderTargetPixels(this.target!, 0, 0, shot.width, shot.height, image);
      return hiddenInDepthImage(image, shot.width, shot.height, shot.projected, camera, radius * SELF_SHARE);
    } catch (error) {
      this.fail(error);
      return none;
    }
  }

  /**
   * The same without the stall: the depth image is read back through a pixel buffer and a fence, so the main thread
   * goes on rendering frames until the GPU has the answer. The points are projected with the camera as it was when the
   * image was drawn; the caller drops an answer for a camera that has moved since. Falls back to the synchronous read
   * where three has no asynchronous one.
   */
  async hiddenAsync(
    camera: THREE.PerspectiveCamera,
    points: readonly THREE.Vector3[],
    radius: number,
  ): Promise<boolean[]> {
    const renderer = this.renderer;
    if (typeof renderer.readRenderTargetPixelsAsync !== 'function') return this.hidden(camera, points, radius);
    const none = points.map(() => false);
    if (!points.length || this.disposed) return none;
    try {
      const shot = this.render(camera, points);
      const image = new Uint8Array(shot.width * shot.height * 4);
      await withTimeout(
        renderer.readRenderTargetPixelsAsync(this.target!, 0, 0, shot.width, shot.height, image),
        READ_TIMEOUT_MS,
      );
      return hiddenInDepthImage(image, shot.width, shot.height, shot.projected, camera, radius * SELF_SHARE);
    } catch (error) {
      this.fail(error);
      return none;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.target?.dispose();
    this.target = null;
    this.material.dispose();
  }

  private fail(error: unknown): void {
    // Leaving the page disposes the probe and then forces the context loss: a read that fails because of that is not news.
    if (this.disposed) return;
    if (!this.warned) console.warn('Area callouts: the depth test failed, nothing is hidden:', error);
    this.warned = true;
  }

  /** Draws the depth into the target (made or resized as needed) and projects the points with the camera as it is now. */
  private render(camera: THREE.PerspectiveCamera, points: readonly THREE.Vector3[]) {
    const size = this.renderer.domElement;
    const aspect = size.clientWidth > 0 && size.clientHeight > 0 ? size.clientWidth / size.clientHeight : camera.aspect;
    const width = aspect >= 1 ? DEPTH_IMAGE_SIDE : Math.max(1, Math.round(DEPTH_IMAGE_SIDE * aspect));
    const height = aspect >= 1 ? Math.max(1, Math.round(DEPTH_IMAGE_SIDE / aspect)) : DEPTH_IMAGE_SIDE;
    if (!this.target || this.target.width !== width || this.target.height !== height) {
      this.target?.dispose();
      this.target = new THREE.WebGLRenderTarget(width, height, {
        magFilter: THREE.NearestFilter,
        minFilter: THREE.NearestFilter,
        depthBuffer: true,
        stencilBuffer: false,
      });
    }
    this.draw(camera);
    camera.updateMatrixWorld();
    const projected = points.map((point): ProbePoint => {
      const ndc = this.scratch.copy(point).project(camera);
      const view = point.clone().applyMatrix4(camera.matrixWorldInverse);
      return { x: ndc.x, y: ndc.y, distance: -view.z };
    });
    return { width, height, projected };
  }

  /**
   * Draws the scene's depth into the target; the renderer's own state is put back.
   *
   * Limitation: every visible mesh is drawn with the one depth material, whatever its own material says – a
   * double-sided or back-face-culled mesh is drawn as the depth material's front side only, and a transparent or
   * alpha-tested part (a cut-out texture, glass) occludes like an opaque one. The viewer's models are opaque
   * single-sided scans, so this is not handled; a model that needs it would need the depth material per source material.
   */
  private draw(camera: THREE.Camera): void {
    const { renderer, scene, target } = this;
    const previous = {
      target: renderer.getRenderTarget(),
      alpha: renderer.getClearAlpha(),
      background: scene.background,
      override: scene.overrideMaterial,
      color: renderer.getClearColor(this.clear).clone(),
    };
    try {
      scene.background = null;
      scene.overrideMaterial = this.material;
      renderer.setRenderTarget(target);
      renderer.setClearColor(0xffffff, 1);
      renderer.clear();
      renderer.render(scene, camera);
    } finally {
      scene.background = previous.background;
      scene.overrideMaterial = previous.override;
      renderer.setRenderTarget(previous.target);
      renderer.setClearColor(previous.color, previous.alpha);
    }
  }
}

/** `promise`, or a rejection when it has not settled in `ms` (the late result is ignored). */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the depth image was not read within ${ms} ms`)), ms);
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
