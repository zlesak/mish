/**
 * The visible parts of the areas in one view (#453): pure functions over the image of the area-ID pass (AreaIdPass) –
 * no `three`, no DOM – so they are unit-tested on fixture images and could run in a worker.
 *
 * The pass draws the model with, per pixel, the number of the area the surface shows there and the distance of that
 * surface from the camera. Here that image is decoded ({@link decodeAreaIdImage}), every pixel gets its distance from
 * the edge of its own region ({@link distanceToEdge}, a chamfer distance transform in which the image border is an
 * edge too), and every region its size, bounds and the pixel deepest inside it ({@link visibleRegions}) – where the
 * area's label dot goes. {@link unproject} turns such a pixel back into a point on the model, so the dot can stay on
 * the same spot of the surface while the camera moves.
 */

/** No model in this pixel (the cleared background of the pass). */
export const BACKGROUND_ID = 0;
/** The model's surface without an area (a mesh without texture coordinates, a texel of no area). */
export const NO_AREA_ID = 0xffff;
/** A region whose deepest pixel is closer than this to its edge (CSS pixels) is a sliver: no label (#453). */
export const MIN_REGION_RADIUS_PX = 4;

/** The pass's image decoded: rows from the top (as the canvas), one id and one depth per pixel. */
export interface AreaIdImage {
  width: number;
  height: number;
  /** {@link BACKGROUND_ID}, {@link NO_AREA_ID}, or the area's number (index in the texture's areas + 1). */
  ids: Uint16Array;
  /** Distance from the camera along its axis, 0 = near plane … 65535 = far plane (linear); 0 for the background. */
  depth: Uint16Array;
}

/**
 * The RGBA bytes the pass reads back (rows from the bottom, as WebGL reads them): red + 256 · green is the id, blue ·
 * 256 + alpha the depth. Returned with rows from the top.
 */
export function decodeAreaIdImage(rgba: ArrayLike<number>, width: number, height: number): AreaIdImage {
  const ids = new Uint16Array(width * height);
  const depth = new Uint16Array(width * height);
  for (let y = 0; y < height; y++) {
    const from = (height - 1 - y) * width;
    const to = y * width;
    for (let x = 0; x < width; x++) {
      const p = (from + x) * 4;
      ids[to + x] = rgba[p]! + 256 * rgba[p + 1]!;
      depth[to + x] = rgba[p + 2]! * 256 + rgba[p + 3]!;
    }
  }
  return { width, height, ids, depth };
}

/** The pass's encoding of one pixel (the shader's, for tests and fixtures): RGBA bytes of an id and a linear depth 0–1. */
export function encodeAreaIdPixel(id: number, depth01: number): [number, number, number, number] {
  const q = Math.round(Math.min(1, Math.max(0, depth01)) * 65535);
  return [id & 255, id >> 8, q >> 8, q & 255];
}

const DIAGONAL = Math.SQRT2;
const HALF_DIAGONAL = Math.SQRT1_2;
/** Pixels this much less deep than a region's deepest still count as its deepest (see {@link visibleRegions}). */
export const PLATEAU_PX = 1;

/**
 * Per pixel the distance (in pixels) from its centre to the edge of its region: the nearest boundary with a pixel of
 * another id, or the image border. Two passes of an 8-neighbour chamfer transform (steps 1 and √2, at most about 8 %
 * long against the true distance) that only walk through pixels of the same id, so a region's distance never leaks into
 * its neighbour. A pixel next to the edge is half a pixel from it, one that touches another id only at a corner √2 / 2.
 */
export function distanceToEdge(ids: Uint16Array, width: number, height: number): Float32Array {
  const d = new Float32Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const id = ids[i]!;
      const edge =
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1 ||
        ids[i - 1] !== id ||
        ids[i + 1] !== id ||
        ids[i - width] !== id ||
        ids[i + width] !== id;
      // Only a corner touches another id (a reflex corner of the region): the edge is that corner, √2 / 2 away.
      const corner =
        !edge &&
        (ids[i - width - 1] !== id ||
          ids[i - width + 1] !== id ||
          ids[i + width - 1] !== id ||
          ids[i + width + 1] !== id);
      d[i] = edge ? 0.5 : corner ? HALF_DIAGONAL : Infinity;
    }
  // Forward: from the left and the row above.
  for (let y = 1; y < height; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const id = ids[i]!;
      let v = d[i]!;
      if (ids[i - 1] === id && d[i - 1]! + 1 < v) v = d[i - 1]! + 1;
      if (ids[i - width] === id && d[i - width]! + 1 < v) v = d[i - width]! + 1;
      if (ids[i - width - 1] === id && d[i - width - 1]! + DIAGONAL < v) v = d[i - width - 1]! + DIAGONAL;
      if (ids[i - width + 1] === id && d[i - width + 1]! + DIAGONAL < v) v = d[i - width + 1]! + DIAGONAL;
      d[i] = v;
    }
  // Backward: from the right and the row below.
  for (let y = height - 2; y >= 0; y--)
    for (let x = width - 2; x >= 1; x--) {
      const i = y * width + x;
      const id = ids[i]!;
      let v = d[i]!;
      if (ids[i + 1] === id && d[i + 1]! + 1 < v) v = d[i + 1]! + 1;
      if (ids[i + width] === id && d[i + width]! + 1 < v) v = d[i + width]! + 1;
      if (ids[i + width + 1] === id && d[i + width + 1]! + DIAGONAL < v) v = d[i + width + 1]! + DIAGONAL;
      if (ids[i + width - 1] === id && d[i + width - 1]! + DIAGONAL < v) v = d[i + width - 1]! + DIAGONAL;
      d[i] = v;
    }
  return d;
}

/** One id's visible region in the pass's image (all its pixels, connected or not), in the image's pixels. */
export interface VisibleRegion {
  id: number;
  /** How many pixels show it. */
  pixels: number;
  /** Bounds, inclusive. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /** The pixel deepest inside the region: where its dot goes. */
  x: number;
  y: number;
  /** That pixel's distance from the region's edge: the radius of the largest circle around it inside the region. */
  radius: number;
}

/**
 * Every region of the image except the background, with its deepest pixel: the largest distance from the edge; of the
 * pixels (nearly) that deep – within {@link PLATEAU_PX} (less for a small region), the chamfer steps make plateaus – the
 * one nearest to their centroid, so a long even strip is labelled in its middle and the choice does not flip between
 * equal pixels. Three linear passes (the last two only over each region's bounds).
 */
export function visibleRegions(
  image: Pick<AreaIdImage, 'ids' | 'width' | 'height'>,
  distance: Float32Array = distanceToEdge(image.ids, image.width, image.height),
): Map<number, VisibleRegion> {
  const { ids, width, height } = image;
  const regions = new Map<number, VisibleRegion>();
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const id = ids[i]!;
      if (id === BACKGROUND_ID) continue;
      const d = distance[i]!;
      const region = regions.get(id);
      if (!region) {
        regions.set(id, { id, pixels: 1, minX: x, minY: y, maxX: x, maxY: y, x, y, radius: d });
        continue;
      }
      region.pixels++;
      if (x < region.minX) region.minX = x;
      if (x > region.maxX) region.maxX = x;
      if (y > region.maxY) region.maxY = y;
      if (d > region.radius) {
        region.radius = d;
        region.x = x;
        region.y = y;
      }
    }
  // The plateau of each region (within a pixel of its deepest), its centroid, then its pixel nearest that centroid.
  const sums = new Map<number, { x: number; y: number; n: number; best: number }>();
  for (const region of regions.values()) sums.set(region.id, { x: 0, y: 0, n: 0, best: Infinity });
  const plateau = (i: number, region: VisibleRegion) =>
    distance[i]! >= region.radius - Math.min(PLATEAU_PX, 0.15 * region.radius);
  for (const region of regions.values())
    for (let y = region.minY; y <= region.maxY; y++)
      for (let x = region.minX; x <= region.maxX; x++) {
        const i = y * width + x;
        if (ids[i] !== region.id || !plateau(i, region)) continue;
        const sum = sums.get(region.id)!;
        sum.x += x;
        sum.y += y;
        sum.n++;
      }
  for (const region of regions.values()) {
    const sum = sums.get(region.id)!;
    const cx = sum.x / sum.n;
    const cy = sum.y / sum.n;
    for (let y = region.minY; y <= region.maxY; y++)
      for (let x = region.minX; x <= region.maxX; x++) {
        const i = y * width + x;
        if (ids[i] !== region.id || !plateau(i, region)) continue;
        const gap = (x - cx) ** 2 + (y - cy) ** 2;
        if (gap < sum.best) {
          sum.best = gap;
          region.x = x;
          region.y = y;
          region.radius = distance[i]!;
        }
      }
  }
  return regions;
}

/** The camera of a pass, as plain numbers (three's column-major `elements`). */
export interface PassCamera {
  /** Inverse projection matrix. */
  projectionInverse: ArrayLike<number>;
  /** Camera → world. */
  matrixWorld: ArrayLike<number>;
  near: number;
  far: number;
}

/**
 * The point of the model's surface under the centre of pixel (x, y) of the pass's image (rows from the top), from the
 * depth the pass stored there; `null` for the background.
 */
export function unproject(
  image: Pick<AreaIdImage, 'ids' | 'depth' | 'width' | 'height'>,
  camera: PassCamera,
  x: number,
  y: number,
): [number, number, number] | null {
  const i = y * image.width + x;
  if (x < 0 || y < 0 || x >= image.width || y >= image.height || image.ids[i] === BACKGROUND_ID) return null;
  const distance = camera.near + (image.depth[i]! / 65535) * (camera.far - camera.near);
  // A point of the pixel's ray in view space (any depth: the far plane), scaled to the stored distance along −z.
  const nx = ((x + 0.5) / image.width) * 2 - 1;
  const ny = 1 - ((y + 0.5) / image.height) * 2;
  const p = camera.projectionInverse;
  const w = p[3]! * nx + p[7]! * ny + p[11]! + p[15]!;
  const vx = (p[0]! * nx + p[4]! * ny + p[8]! + p[12]!) / w;
  const vy = (p[1]! * nx + p[5]! * ny + p[9]! + p[13]!) / w;
  const vz = (p[2]! * nx + p[6]! * ny + p[10]! + p[14]!) / w;
  if (!(vz < 0)) return null;
  const s = distance / -vz;
  const [ex, ey, ez] = [vx * s, vy * s, vz * s];
  const m = camera.matrixWorld;
  return [
    m[0]! * ex + m[4]! * ey + m[8]! * ez + m[12]!,
    m[1]! * ex + m[5]! * ey + m[9]! * ez + m[13]!,
    m[2]! * ex + m[6]! * ey + m[10]! * ez + m[14]!,
  ];
}

/**
 * The normal of the surface around pixel (x, y), from the points `step` pixels to the side and below (or above and to
 * the other side, whichever stays in the same region), turned towards the camera; `null` where it cannot be told.
 */
export function surfaceNormal(
  image: Pick<AreaIdImage, 'ids' | 'depth' | 'width' | 'height'>,
  camera: PassCamera,
  x: number,
  y: number,
  step: number,
): [number, number, number] | null {
  const id = image.ids[y * image.width + x];
  const at = (px: number, py: number) =>
    px >= 0 && py >= 0 && px < image.width && py < image.height && image.ids[py * image.width + px] === id
      ? unproject(image, camera, px, py)
      : null;
  const centre = at(x, y);
  if (!centre) return null;
  const s = Math.max(1, Math.round(step));
  const side = at(x + s, y) ?? at(x - s, y);
  const below = at(x, y + s) ?? at(x, y - s);
  if (!side || !below) return null;
  const a = [side[0] - centre[0], side[1] - centre[1], side[2] - centre[2]];
  const b = [below[0] - centre[0], below[1] - centre[1], below[2] - centre[2]];
  let n: [number, number, number] = [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ];
  const length = Math.hypot(...n);
  if (!(length > 0)) return null;
  n = [n[0] / length, n[1] / length, n[2] / length];
  const m = camera.matrixWorld;
  const toCamera = [m[12]! - centre[0], m[13]! - centre[1], m[14]! - centre[2]];
  if (n[0] * toCamera[0]! + n[1] * toCamera[1]! + n[2] * toCamera[2]! < 0) n = [-n[0], -n[1], -n[2]];
  return n;
}
