import { ALPHA_THRESHOLD, colorMatch, type MaskRequest } from './textureMask';
import type { RGB } from './types';

/**
 * Where the camera looks at a highlighted area (#268 "Natočení na oblast"). Pure functions over plain typed arrays, so
 * they run in the mask worker (no `three` there: the worker is an isolated script, @mish/mf-config) and in unit tests.
 *
 * - Target: the surface point of the area's largest connected part nearest to that part's area-weighted centroid. The
 *   centroid itself lies off the surface for a curved or concave area (inside the model), and between the parts of a
 *   split one.
 * - Normal: the area-weighted mean of the part's triangle normals, over every mesh of the model and every triangle.
 * - Distance: the part's bounding radius fills {@link FOCUS_FILL} of the narrower field of view, within the orbit limits.
 * - Occlusion: rays from the camera to the target and a few sample points of the part, against every triangle of the
 *   model. When the view along the normal is blocked, a bounded set of directions around the normal is tried; when
 *   all are blocked, the least occluded one wins and the blocking meshes are reported.
 */

export type Vec3 = [number, number, number];

/** One mesh of the model as the worker gets it: local positions, its world matrix, optional index and UVs. */
export interface FocusMesh {
  /** Shown to the user when this mesh hides the area (the mesh name from the file, or a generated one). */
  name: string;
  positions: Float32Array;
  index: Uint32Array | null;
  /** `null`: the mesh carries no texture coordinates, it can only hide an area. */
  uvs: Float32Array | null;
  /** Local → world, 16 numbers column-major (three's `Matrix4.elements`); `null` = identity. */
  matrix?: ArrayLike<number> | null;
}

/** How the area texture is sampled, as the model's material samples it (Model.alignTextureToModelMaterial). */
export interface UvSampling {
  /** `true` (three's default, OBJ): image row = (1 − v) · height; `false` (glTF): row = v · height. */
  flipY: boolean;
  /** Repeat wrapping in u / v; otherwise UVs are clamped to the edge. */
  wrapU: boolean;
  wrapV: boolean;
  /** Mirrored repeat: every other repetition runs backwards (`wrapU`/`wrapV` are true then). */
  mirrorU?: boolean;
  mirrorV?: boolean;
  /** The texture's transform (`Texture.matrix`, column-major 3 × 3); absent: none. */
  matrix?: number[];
}

const wrapped = (t: number, repeat: boolean, mirror?: boolean) => {
  if (t >= 0 && t <= 1 && (!repeat || t < 1)) return t;
  if (mirror) return 1 - Math.abs(t - 2 * Math.floor(t / 2) - 1);
  return repeat ? t - Math.floor(t) : Math.min(1, Math.max(0, t));
};

/**
 * Where in the texture the material samples the surface point (u, v): both 0–1, `v` not yet flipped (see `flipY`).
 * `null` for a coordinate that is not a number.
 */
export function textureSpot(sampling: UvSampling, u: number, v: number): [u: number, v: number] | null {
  const m = sampling.matrix;
  const tu = m ? m[0]! * u + m[3]! * v + m[6]! : u;
  const tv = m ? m[1]! * u + m[4]! * v + m[7]! : v;
  if (!Number.isFinite(tu) || !Number.isFinite(tv)) return null;
  return [wrapped(tu, sampling.wrapU, sampling.mirrorU), wrapped(tv, sampling.wrapV, sampling.mirrorV)];
}

/** Pixels of the area in the (areas) texture, row by row from the top. */
export interface AreaMask {
  inside: Uint8Array;
  width: number;
  height: number;
}

/** The camera the focus is computed for. */
export interface FocusView {
  /** Vertical field of view in radians. */
  fovY: number;
  aspect: number;
  minDistance: number;
  maxDistance: number;
}

export interface AreaFocus {
  /** Where the camera looks: on the area's surface. */
  target: Vec3;
  /** Area-weighted mean normal of the area's largest part. */
  normal: Vec3;
  /** Unit vector from the target to the camera (the normal, or another direction when that one is occluded). */
  direction: Vec3;
  distance: number;
  /** `target + direction · distance`. */
  position: Vec3;
  /** Bounding radius of the largest part around the target. */
  radius: number;
  /** Connected parts of the area. */
  parts: number;
  /** Pieces of the area (all parts): a triangle of a very coarse model is counted by the pieces it was cut into. */
  triangles: number;
  /** Even the least occluded direction has something in front of the area. */
  occluded: boolean;
  /** Share of the sample rays blocked from the chosen position, 0–1. */
  occlusion: number;
  /** Names of the meshes in front of the area from the chosen position (empty when it is not occluded). */
  occluders: string[];
}

/** Share of the narrower half field of view the area's bounding radius takes. */
export const FOCUS_FILL = 0.5;
/** Rings of candidate directions around the normal (degrees from it), tried from the closest. */
export const RING_ANGLES_DEG = [25, 50, 75] as const;
/** Directions per ring. */
export const RING_STEPS = 6;
/** Most sample rays per candidate (the target plus triangle centres of the part). */
export const MAX_SAMPLES = 9;
/** Upper bound of ray × triangle tests of one focus (≈ 1–2 s in a worker); larger models get fewer rays. */
export const RAY_TEST_BUDGET = 150_000_000;
/** Fewest candidates on a huge model: the normal and the first ring. */
const MIN_CANDIDATES = 1 + RING_STEPS;
/** Orbit controls keep +y up: a direction closer than this to the pole (radians) is tilted off it. */
export const MIN_POLAR = 0.1;
/**
 * A sample whose triangle faces the camera less than this (cosine) is not expected to be visible from there – the
 * back or the horizon of a curved area – and does not count as occluded.
 */
const MIN_FACING = 0.2;
/** A hit this close to the end of a ray (share of its length) is the sample's own surface, not an occluder. */
const END_EPSILON = 1e-4;

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const normalize = (a: Vec3): Vec3 => {
  const l = length(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
/** Without −0, so results compare cleanly. */
const clean = (a: Vec3): Vec3 => [a[0] + 0, a[1] + 0, a[2] + 0];

/** Pixels of the area colour (same tolerance and alpha threshold as the highlight itself, textureMask). */
export function areaMaskFromPixels(maskData: Uint8ClampedArray, width: number, height: number, color: RGB): AreaMask {
  const inside = new Uint8Array(width * height);
  for (let i = 0; i < inside.length; i++) {
    const p = i * 4;
    inside[i] =
      (maskData[p + 3] ?? 0) > ALPHA_THRESHOLD &&
      colorMatch(maskData[p] ?? 0, maskData[p + 1] ?? 0, maskData[p + 2] ?? 0, color.r, color.g, color.b)
        ? 1
        : 0;
  }
  return { inside, width, height };
}

/** The model in world space: per mesh its positions, index and triangle count, plus a bounding sphere. */
interface WorldMesh {
  name: string;
  positions: Float32Array;
  index: Uint32Array | null;
  triangles: number;
  centre: Vec3;
  radius: number;
  /**
   * The world matrix mirrors (negative determinant): three then draws the mesh with the winding reversed, so corners
   * 1 and 2 are swapped here to keep the normal of the visible front (DEVCR-268 M1).
   */
  mirrored: boolean;
}

function toWorld(mesh: FocusMesh, ordinal: number): WorldMesh {
  const m = mesh.matrix;
  const src = mesh.positions;
  const positions = new Float32Array(src.length);
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < src.length; i += 3) {
    const x = src[i]!;
    const y = src[i + 1]!;
    const z = src[i + 2]!;
    const wx = m ? m[0]! * x + m[4]! * y + m[8]! * z + m[12]! : x;
    const wy = m ? m[1]! * x + m[5]! * y + m[9]! * z + m[13]! : y;
    const wz = m ? m[2]! * x + m[6]! * y + m[10]! * z + m[14]! : z;
    positions[i] = wx;
    positions[i + 1] = wy;
    positions[i + 2] = wz;
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wz < minZ) minZ = wz;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
    if (wz > maxZ) maxZ = wz;
  }
  const vertices = Math.floor(src.length / 3);
  const triangles = Math.floor((mesh.index ? mesh.index.length : vertices) / 3);
  const centre: Vec3 = vertices ? [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2] : [0, 0, 0];
  const radius = vertices ? length([maxX - minX, maxY - minY, maxZ - minZ]) / 2 : 0;
  const mirrored = m
    ? m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) -
        m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) +
        m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!) <
      0
    : false;
  return {
    name: mesh.name || `mesh ${ordinal + 1}`,
    positions,
    index: mesh.index,
    triangles,
    centre,
    radius,
    mirrored,
  };
}

const corner = (mesh: WorldMesh, t: number, k: number) => {
  const slot = mesh.mirrored && k > 0 ? 3 - k : k;
  return mesh.index ? mesh.index[t * 3 + slot]! : t * 3 + slot;
};
const point = (positions: Float32Array, i: number): Vec3 => [
  positions[i * 3]!,
  positions[i * 3 + 1]!,
  positions[i * 3 + 2]!,
];

/** Area triangles in world space: 9 coordinates each, plus the mesh and triangle they came from. */
interface AreaTriangles {
  coords: Float64Array;
  mesh: Uint32Array;
  triangle: Uint32Array;
  count: number;
}

/** Index of the mask pixel at (u, v) as the material samples it, or `-1` for a coordinate that is not a number. */
export function maskPixel(width: number, height: number, sampling: UvSampling, u: number, v: number): number {
  const spot = textureSpot(sampling, u, v);
  if (!spot) return -1;
  const [uu, vv] = spot;
  const x = Math.min(width - 1, Math.floor(uu * width));
  const row = sampling.flipY ? (1 - vv) * height : vv * height;
  const y = Math.min(height - 1, Math.max(0, Math.floor(row)));
  return y * width + x;
}

function sampleMask(mask: AreaMask, sampling: UvSampling, u: number, v: number): boolean {
  const pixel = maskPixel(mask.width, mask.height, sampling, u, v);
  return pixel >= 0 && mask.inside[pixel] === 1;
}

/** The longest edge in the texture a triangle is sampled whole with; a bigger one is cut into pieces of that size. */
const PIECE_UV = 1 / 32;
/** Most cuts along an edge. */
const MAX_CUTS = 32;
/** Most pieces of one model; past it the remaining triangles stay whole, which bounds a model with tiled UVs. */
const MAX_PIECES = 250_000;

/** Into how many parts each edge of a triangle is cut: a power of two, so neighbours' pieces meet at their corners. */
function cutsFor(u0: number, v0: number, u1: number, v1: number, u2: number, v2: number): number {
  // Squared lengths: this runs for every triangle of the model.
  const squared = (du: number, dv: number) => du * du + dv * dv;
  const longest = Math.max(squared(u1 - u0, v1 - v0), squared(u2 - u1, v2 - v1), squared(u0 - u2, v0 - v2));
  let cuts = 1;
  while (cuts < MAX_CUTS && (cuts * PIECE_UV) ** 2 < longest) cuts *= 2;
  return cuts;
}

/** The corners of the `cuts`² pieces of a triangle, each as three (b, c) weights of its corners 1 and 2. */
function pieces(cuts: number): [number, number][][] {
  const at = (i: number, j: number): [number, number] => [i / cuts, j / cuts];
  const out: [number, number][][] = [];
  for (let i = 0; i < cuts; i++)
    for (let j = 0; i + j < cuts; j++) {
      out.push([at(i, j), at(i + 1, j), at(i, j + 1)]);
      if (i + j + 1 < cuts) out.push([at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
    }
  return out;
}

/**
 * Triangles whose texture lies in the area: at least two of four samples (the three UV corners and the UV centroid)
 * fall on area pixels. The centroid catches a small area inside one large triangle's corner pair. A triangle much
 * bigger than that in the texture (a very coarse model) is judged and returned by pieces, else a smaller area inside it
 * would be missed by all four samples.
 */
function collectAreaTriangles(
  meshes: readonly FocusMesh[],
  world: readonly WorldMesh[],
  mask: AreaMask,
  sampling: UvSampling,
): AreaTriangles {
  const coords: number[] = [];
  const meshOf: number[] = [];
  const triangleOf: number[] = [];
  const cache = new Map<number, [number, number][][]>();
  let cut = 0;
  const inArea = (u0: number, v0: number, u1: number, v1: number, u2: number, v2: number) => {
    let hits = 0;
    if (sampleMask(mask, sampling, u0, v0)) hits++;
    if (sampleMask(mask, sampling, u1, v1)) hits++;
    if (sampleMask(mask, sampling, u2, v2)) hits++;
    if (hits < 2 && sampleMask(mask, sampling, (u0 + u1 + u2) / 3, (v0 + v1 + v2) / 3)) hits++;
    return hits >= 2;
  };
  const take = (values: readonly number[], m: number, t: number) => {
    if (!values.every(Number.isFinite)) return;
    coords.push(...values);
    meshOf.push(m);
    triangleOf.push(t);
  };
  meshes.forEach((source, m) => {
    const uvs = source.uvs;
    const mesh = world[m]!;
    if (!uvs) return;
    const p = mesh.positions;
    for (let t = 0; t < mesh.triangles; t++) {
      const i0 = corner(mesh, t, 0);
      const i1 = corner(mesh, t, 1);
      const i2 = corner(mesh, t, 2);
      const u0 = uvs[i0 * 2]!;
      const v0 = uvs[i0 * 2 + 1]!;
      const u1 = uvs[i1 * 2]!;
      const v1 = uvs[i1 * 2 + 1]!;
      const u2 = uvs[i2 * 2]!;
      const v2 = uvs[i2 * 2 + 1]!;
      const cuts = cutsFor(u0, v0, u1, v1, u2, v2);
      // A whole triangle allocates nothing unless it is taken: most models have nothing else.
      if (cuts === 1 || cut + cuts * cuts > MAX_PIECES) {
        if (inArea(u0, v0, u1, v1, u2, v2)) take([...point(p, i0), ...point(p, i1), ...point(p, i2)], m, t);
        continue;
      }
      cut += cuts * cuts;
      let parts = cache.get(cuts);
      if (!parts) cache.set(cuts, (parts = pieces(cuts)));
      const [a, b, c] = [point(p, i0), point(p, i1), point(p, i2)];
      const u = (wb: number, wc: number) => u0 + (u1 - u0) * wb + (u2 - u0) * wc;
      const v = (wb: number, wc: number) => v0 + (v1 - v0) * wb + (v2 - v0) * wc;
      for (const [x, y, z] of parts as [[number, number], [number, number], [number, number]][]) {
        if (!inArea(u(...x), v(...x), u(...y), v(...y), u(...z), v(...z))) continue;
        const at = ([wb, wc]: [number, number]) => add(a, add(scale(sub(b, a), wb), scale(sub(c, a), wc)));
        take([...at(x), ...at(y), ...at(z)], m, t);
      }
    }
  });
  return {
    coords: Float64Array.from(coords),
    mesh: Uint32Array.from(meshOf),
    triangle: Uint32Array.from(triangleOf),
    count: meshOf.length,
  };
}

const vertexOf = (tris: AreaTriangles, t: number, k: number): Vec3 => [
  tris.coords[t * 9 + k * 3]!,
  tris.coords[t * 9 + k * 3 + 1]!,
  tris.coords[t * 9 + k * 3 + 2]!,
];

/**
 * Connected parts of the area, largest surface first. Triangles sharing a vertex position are connected – across
 * meshes and UV seams too (a seam duplicates vertices at the same position). Positions are welded on a grid of a
 * millionth of the area's extent.
 */
function connectedParts(tris: AreaTriangles): number[][] {
  let min = Infinity;
  let max = -Infinity;
  for (const c of tris.coords) {
    if (c < min) min = c;
    if (c > max) max = c;
  }
  const quantum = Math.max((max - min) * 1e-6, 1e-12);
  const parent = Uint32Array.from({ length: tris.count }, (_v, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const firstAt = new Map<string, number>();
  for (let t = 0; t < tris.count; t++) {
    for (let k = 0; k < 3; k++) {
      const [x, y, z] = vertexOf(tris, t, k);
      const key = `${Math.round(x / quantum)},${Math.round(y / quantum)},${Math.round(z / quantum)}`;
      const other = firstAt.get(key);
      if (other === undefined) firstAt.set(key, t);
      else {
        const a = find(t);
        const b = find(other);
        if (a !== b) parent[a] = b;
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let t = 0; t < tris.count; t++) {
    const root = find(t);
    const group = groups.get(root);
    if (group) group.push(t);
    else groups.set(root, [t]);
  }
  const surface = (part: number[]) => part.reduce((sum, t) => sum + triangleArea(tris, t), 0);
  return [...groups.values()]
    .map((part) => ({ part, area: surface(part) }))
    .sort((a, b) => b.area - a.area)
    .map(({ part }) => part);
}

function triangleCross(tris: AreaTriangles, t: number): Vec3 {
  const a = vertexOf(tris, t, 0);
  return cross(sub(vertexOf(tris, t, 1), a), sub(vertexOf(tris, t, 2), a));
}
const triangleArea = (tris: AreaTriangles, t: number) => length(triangleCross(tris, t)) / 2;

/** Closest point of triangle abc to p (Ericson, Real-Time Collision Detection 5.1.5). */
function closestOnTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, scale(ab, d1 / (d1 - d3)));
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, scale(ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    return add(b, scale(sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))));
  }
  const denom = 1 / (va + vb + vc);
  return add(a, add(scale(ab, vb * denom), scale(ac, vc * denom)));
}

/** Target on the surface, mean normal and bounding radius of one part. */
function describePart(tris: AreaTriangles, part: readonly number[]) {
  let total = 0;
  let centroid: Vec3 = [0, 0, 0];
  let normalSum: Vec3 = [0, 0, 0];
  for (const t of part) {
    const n = triangleCross(tris, t);
    const area = length(n) / 2;
    const centre = scale(add(add(vertexOf(tris, t, 0), vertexOf(tris, t, 1)), vertexOf(tris, t, 2)), 1 / 3);
    centroid = add(centroid, scale(centre, area));
    normalSum = add(normalSum, n);
    total += area;
  }
  if (total > 0) centroid = scale(centroid, 1 / total);
  else centroid = vertexOf(tris, part[0]!, 0);

  let target = vertexOf(tris, part[0]!, 0);
  let targetTriangle = part[0]!;
  let best = Infinity;
  for (const t of part) {
    const q = closestOnTriangle(centroid, vertexOf(tris, t, 0), vertexOf(tris, t, 1), vertexOf(tris, t, 2));
    const d = length(sub(q, centroid));
    if (d < best) {
      best = d;
      target = q;
      targetTriangle = t;
    }
  }

  // A closed area (a whole sphere) has normals that cancel out: then the normal of the surface at the target.
  let normal = normalize(normalSum);
  if (length(normalSum) <= 1e-9 * Math.max(total, 1e-30)) normal = normalize(triangleCross(tris, targetTriangle));
  if (length(normal) === 0) normal = [0, 0, 1];

  let radius = 0;
  for (const t of part)
    for (let k = 0; k < 3; k++) radius = Math.max(radius, length(sub(vertexOf(tris, t, k), target)));
  return { target, normal, radius: Math.max(radius, 1e-9) };
}

/** Camera distance at which a sphere of `radius` spans {@link FOCUS_FILL} of the narrower half field of view. */
export function focusDistance(radius: number, view: FocusView): number {
  const halfV = view.fovY / 2;
  const halfH = Math.atan(Math.tan(halfV) * view.aspect);
  const half = Math.max(1e-4, Math.min(halfV, halfH));
  const distance = radius / Math.tan(half * FOCUS_FILL);
  const max = Math.max(view.minDistance, view.maxDistance);
  return Math.min(max, Math.max(view.minDistance, distance));
}

/** The normal first, then {@link RING_ANGLES_DEG} rings of {@link RING_STEPS} directions around it (staggered). */
export function candidateDirections(normal: Vec3): Vec3[] {
  const n = normalize(normal);
  const helper: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const t1 = normalize(cross(n, helper));
  const t2 = cross(n, t1);
  const out: Vec3[] = [n];
  RING_ANGLES_DEG.forEach((deg, ring) => {
    const a = (deg * Math.PI) / 180;
    for (let k = 0; k < RING_STEPS; k++) {
      const phi = (2 * Math.PI * k) / RING_STEPS + (ring % 2 ? Math.PI / RING_STEPS : 0);
      const side = add(scale(t1, Math.cos(phi)), scale(t2, Math.sin(phi)));
      out.push(normalize(add(scale(n, Math.cos(a)), scale(side, Math.sin(a)))));
    }
  });
  return out;
}

/** Tilts a direction off the poles of the orbit (up = +y), where the orbit controls flip the view. */
function offPole(direction: Vec3): Vec3 {
  const limit = Math.cos(MIN_POLAR);
  if (Math.abs(direction[1]) <= limit) return direction;
  const horizontal = normalize([direction[0], 0, direction[2]]);
  const side: Vec3 = length(horizontal) > 0 ? horizontal : [0, 0, 1];
  return normalize(add(scale(side, Math.sin(MIN_POLAR)), [0, Math.sign(direction[1]) * limit, 0]));
}

/** Index of the smallest occlusion; ties keep the earlier candidate (closer to the normal). `-1` for none. */
export function pickLeastOccluded(occlusions: readonly number[]): number {
  let best = -1;
  occlusions.forEach((value, i) => {
    if (best === -1 || value < occlusions[best]!) best = i;
  });
  return best;
}

/** Sample rays per candidate and candidates, so that rays × triangles stays within {@link RAY_TEST_BUDGET}. */
export function occlusionPlan(triangles: number): { samples: number; candidates: number } {
  const all = 1 + RING_ANGLES_DEG.length * RING_STEPS;
  const t = Math.max(1, triangles);
  const samples = Math.max(1, Math.min(MAX_SAMPLES, Math.floor(RAY_TEST_BUDGET / (all * t))));
  if (samples > 1 || all * t <= RAY_TEST_BUDGET) return { samples, candidates: all };
  return { samples: 1, candidates: Math.max(MIN_CANDIDATES, Math.min(all, Math.floor(RAY_TEST_BUDGET / t))) };
}

/** Does the segment from → to cross a triangle of `mesh` before its end? Möller–Trumbore. */
function meshBlocks(mesh: WorldMesh, from: Vec3, d: Vec3, segmentLength: number): boolean {
  // Bounding sphere against the segment first.
  const toCentre = sub(mesh.centre, from);
  const along = Math.min(segmentLength, Math.max(0, dot(toCentre, d) / segmentLength));
  const nearest = add(from, scale(d, along / segmentLength));
  if (length(sub(mesh.centre, nearest)) > mesh.radius * 1.0001 + 1e-9) return false;

  const p = mesh.positions;
  const [ox, oy, oz] = from;
  const [dx, dy, dz] = d;
  for (let t = 0; t < mesh.triangles; t++) {
    const a = corner(mesh, t, 0) * 3;
    const b = corner(mesh, t, 1) * 3;
    const c = corner(mesh, t, 2) * 3;
    const ax = p[a]!;
    const ay = p[a + 1]!;
    const az = p[a + 2]!;
    const e1x = p[b]! - ax;
    const e1y = p[b + 1]! - ay;
    const e1z = p[b + 2]! - az;
    const e2x = p[c]! - ax;
    const e2y = p[c + 1]! - ay;
    const e2z = p[c + 2]! - az;
    const hx = dy * e2z - dz * e2y;
    const hy = dz * e2x - dx * e2z;
    const hz = dx * e2y - dy * e2x;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (det > -1e-14 && det < 1e-14) continue;
    const inv = 1 / det;
    const sx = ox - ax;
    const sy = oy - ay;
    const sz = oz - az;
    const u = (sx * hx + sy * hy + sz * hz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const hit = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (hit > 1e-6 && hit < 1 - END_EPSILON) return true;
  }
  return false;
}

interface Sample {
  point: Vec3;
  normal: Vec3;
}

/** Share of the visible samples blocked from `from`, and the meshes that block them. The target must face the camera. */
function occlusionFrom(world: readonly WorldMesh[], from: Vec3, samples: readonly Sample[]) {
  const occluders = new Set<number>();
  let considered = 0;
  let blocked = 0;
  samples.forEach((sample, i) => {
    const d = sub(sample.point, from);
    const segmentLength = length(d);
    if (segmentLength === 0) return;
    const facing = -dot(sample.normal, d) / segmentLength;
    // The target always counts; other samples only where the camera can see their side of the surface.
    if (i > 0 && facing < MIN_FACING) return;
    considered++;
    if (i === 0 && facing < MIN_FACING) {
      blocked++;
      return;
    }
    let hit = false;
    world.forEach((mesh, m) => {
      if (meshBlocks(mesh, from, d, segmentLength)) {
        hit = true;
        occluders.add(m);
      }
    });
    if (hit) blocked++;
  });
  return { occlusion: considered ? blocked / considered : 1, occluders };
}

/**
 * The whole focus: area triangles of every mesh, the largest part, its target, normal and radius, the distance, then
 * the first unoccluded candidate direction (or the least occluded one). `null` when no triangle shows the area.
 */
export function computeAreaFocus(input: {
  meshes: readonly FocusMesh[];
  mask: AreaMask;
  sampling: UvSampling;
  view: FocusView;
}): AreaFocus | null {
  const world = input.meshes.map(toWorld);
  const tris = collectAreaTriangles(input.meshes, world, input.mask, input.sampling);
  if (tris.count === 0) return null;
  const parts = connectedParts(tris);
  const part = parts[0]!;
  const { target, normal, radius } = describePart(tris, part);
  const distance = focusDistance(radius, input.view);

  const totalTriangles = world.reduce((sum, m) => sum + m.triangles, 0);
  const plan = occlusionPlan(totalTriangles);
  const samples: Sample[] = [{ point: target, normal }];
  const extra = Math.min(plan.samples - 1, part.length);
  for (let k = 0; k < extra; k++) {
    const t = part[Math.floor(((k + 0.5) * part.length) / extra)]!;
    const centre = scale(add(add(vertexOf(tris, t, 0), vertexOf(tris, t, 1)), vertexOf(tris, t, 2)), 1 / 3);
    samples.push({ point: centre, normal: normalize(triangleCross(tris, t)) });
  }

  const candidates = candidateDirections(normal).slice(0, plan.candidates).map(offPole);
  const scores: number[] = [];
  const blockers: Set<number>[] = [];
  for (const direction of candidates) {
    const result = occlusionFrom(world, add(target, scale(direction, distance)), samples);
    scores.push(result.occlusion);
    blockers.push(result.occluders);
    if (result.occlusion === 0) break;
  }
  const chosen = pickLeastOccluded(scores);
  const direction = candidates[chosen]!;
  const occlusion = scores[chosen]!;
  return {
    target: clean(target),
    normal: clean(normal),
    direction: clean(direction),
    distance,
    position: clean(add(target, scale(direction, distance))),
    radius,
    parts: parts.length,
    triangles: tris.count,
    occluded: occlusion > 0,
    occlusion,
    occluders: occlusion > 0 ? [...blockers[chosen]!].sort((a, b) => a - b).map((m) => world[m]!.name) : [],
  };
}

/** One area to find an anchor for: the caller's key and the colour of the area in the mask. */
export interface AnchorArea {
  key: string;
  color: RGB;
}

/**
 * Where an area's callout (#286) is attached: a point on the model's surface deep inside the area's largest connected
 * part (#453: farthest from the area's edge along the surface, not the point nearest a centroid, which lies on the
 * edge of a curved or concave area). `normal` is the mean normal of that part, as the focus has it; it is wrong for a
 * ring or a tube (the normals cancel out), so what decides whether the point faces the camera is `surfaceNormal`, the
 * normal of the surface around the point. `surface` is the area's whole surface (every part), the callouts' priority.
 * The viewer uses these points until the area-ID pass (#453, AreaIdPass) has seen the view at rest, and wherever that
 * pass is not available.
 */
export interface AreaAnchor {
  key: string;
  point: Vec3;
  normal: Vec3;
  /** The normal of the model's surface at `point` (the triangles around it, front side). */
  surfaceNormal: Vec3;
  /**
   * Other places on the same part to attach the callout, spread over its deep inside (at most
   * {@link ALTERNATIVE_ANCHORS}). A ring or a tube has no single natural anchor, and the one above may face away from
   * the camera: the viewer takes `point` while it faces the camera well, else the most facing of these.
   */
  alternatives?: readonly { point: Vec3; surfaceNormal: Vec3 }[];
  surface: number;
  /** Triangles of the area (all parts). */
  triangles: number;
  /** The texture whose areas mask the anchor comes from (set by the viewer, not by the worker). */
  texture?: string;
}

/** RGBA pixels of a mask texture, row by row from the top. */
export interface MaskPixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Most alternative anchors per area (#286). */
export const ALTERNATIVE_ANCHORS = 7;
/** Alternatives are taken from the triangles at least this deep, as a share of the deepest one (#453). */
export const DEEP_SHARE = 0.5;
/** The main anchor is the triangle nearest the centroid among those at least this share of the deepest (#453). */
export const PLATEAU_SHARE = 0.9;

/**
 * The area (index into `areas`) whose colour the mask shows at (u, v), as the material samples it; `-1` for none or a
 * transparent pixel. Remembered per distinct colour (a mask has few), so the lookups stay cheap.
 */
function areaClassifier(
  pixels: MaskPixels,
  sampling: UvSampling,
  areas: readonly AnchorArea[],
): (u: number, v: number) => number {
  const byColour = new Map<number, number>();
  return (u, v) => {
    const pixel = maskPixel(pixels.width, pixels.height, sampling, u, v);
    if (pixel < 0) return -1;
    return areaOfPixel(pixels.data, pixel * 4, areas, byColour);
  };
}

function areaOfPixel(
  data: Uint8ClampedArray,
  p: number,
  areas: readonly AnchorArea[],
  byColour: Map<number, number>,
): number {
  if ((data[p + 3] ?? 0) <= ALPHA_THRESHOLD) return -1;
  const r = data[p] ?? 0;
  const g = data[p + 1] ?? 0;
  const b = data[p + 2] ?? 0;
  const key = (r << 16) | (g << 8) | b;
  let found = byColour.get(key);
  if (found === undefined) {
    found = areas.findIndex((area) => colorMatch(r, g, b, area.color.r, area.color.g, area.color.b));
    byColour.set(key, found);
  }
  return found;
}

/**
 * The area-index image of one texture (#453), built once in the worker next to the anchors: per pixel of the areas mask
 * the number of its area – the index into `areas` plus one, `0` for no area – with the colour tolerance and alpha
 * threshold of the highlight. Rows from the top, as the mask. One byte per pixel when there are fewer than 255 areas,
 * else two (little-endian). The viewer uploads it as a texture for the area-ID pass (AreaIdPass).
 */
export interface AreaIndexImage {
  data: Uint8Array;
  width: number;
  height: number;
  /** Bytes per pixel. */
  channels: 1 | 2;
  /** `keys[i]` is the area of number `i + 1`. */
  keys: string[];
}

/**
 * The largest side of an area-index image the worker hands out (#453): a bigger mask is scaled down to it (nearest
 * texel), which bounds the cached images (at most 16 MB, 32 MB with 255+ areas). What a texel this size loses is far
 * below the 4 px the pass needs to show a label.
 */
export const MAX_AREA_INDEX_SIDE = 4096;

/**
 * The index scaled down (nearest texel) so that neither side exceeds `max`, the GPU's largest texture: three does not
 * scale a DataTexture, and one the GPU refuses samples as 0 – every pixel would be "no area" and every label hidden.
 */
export function fitAreaIndex(index: AreaIndexImage, max: number): AreaIndexImage {
  if (!(max > 0) || (index.width <= max && index.height <= max)) return index;
  const scale = max / Math.max(index.width, index.height);
  const width = Math.max(1, Math.floor(index.width * scale));
  const height = Math.max(1, Math.floor(index.height * scale));
  const c = index.channels;
  const data = new Uint8Array(width * height * c);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(index.height - 1, Math.floor(((y + 0.5) / height) * index.height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(index.width - 1, Math.floor(((x + 0.5) / width) * index.width));
      for (let k = 0; k < c; k++) data[(y * width + x) * c + k] = index.data[(sy * index.width + sx) * c + k]!;
    }
  }
  return { ...index, data, width, height };
}

/**
 * The area-index image of a mask (see {@link AreaIndexImage}), at most {@link MAX_AREA_INDEX_SIDE} on a side: a bigger
 * mask is read at the nearest pixel of each texel, so the full-size image is never made.
 */
export function buildAreaIndex(pixels: MaskPixels, areas: readonly AnchorArea[]): AreaIndexImage {
  const { data } = pixels;
  const scale = Math.min(1, MAX_AREA_INDEX_SIDE / Math.max(pixels.width, pixels.height));
  const width = Math.max(1, Math.floor(pixels.width * scale));
  const height = Math.max(1, Math.floor(pixels.height * scale));
  const channels = areas.length < 255 ? 1 : 2;
  const out = new Uint8Array(width * height * channels);
  const byColour = new Map<number, number>();
  for (let y = 0; y < height; y++) {
    const sy = scale === 1 ? y : Math.min(pixels.height - 1, Math.floor(((y + 0.5) / height) * pixels.height));
    for (let x = 0; x < width; x++) {
      const sx = scale === 1 ? x : Math.min(pixels.width - 1, Math.floor(((x + 0.5) / width) * pixels.width));
      const id = areaOfPixel(data, (sy * pixels.width + sx) * 4, areas, byColour) + 1;
      const i = y * width + x;
      if (channels === 1) out[i] = id;
      else {
        out[i * 2] = id & 255;
        out[i * 2 + 1] = id >> 8;
      }
    }
  }
  return { data: out, width, height, channels, keys: areas.map((area) => area.key) };
}

/** A growing list of (mesh, triangle, area) triples without a JS object per entry. */
class TriangleLog {
  size = 0;
  private data = new Uint32Array(3 * 4096);
  add(mesh: number, triangle: number, area: number): void {
    if (this.size * 3 + 3 > this.data.length) {
      const grown = new Uint32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    const at = this.size * 3;
    this.data[at] = mesh;
    this.data[at + 1] = triangle;
    this.data[at + 2] = area;
    this.size++;
  }
  mesh = (i: number) => this.data[i * 3]!;
  triangle = (i: number) => this.data[i * 3 + 1]!;
  area = (i: number) => this.data[i * 3 + 2]!;
}

/** Union-find over `count` items (path halving). */
function unionFind(count: number) {
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  return {
    find,
    union(a: number, b: number) {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    },
  };
}

/** A min-heap of (distance, vertex) pairs for the interior distance (Dijkstra); stale entries are skipped by the caller. */
class DistanceHeap {
  private keys = new Float64Array(64);
  private values = new Int32Array(64);
  size = 0;
  push(key: number, value: number): void {
    if (this.size === this.keys.length) {
      const keys = new Float64Array(this.size * 2);
      keys.set(this.keys);
      this.keys = keys;
      const values = new Int32Array(this.size * 2);
      values.set(this.values);
      this.values = values;
    }
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent]! <= key) break;
      this.keys[i] = this.keys[parent]!;
      this.values[i] = this.values[parent]!;
      i = parent;
    }
    this.keys[i] = key;
    this.values[i] = value;
  }
  /** Removes the smallest entry; read it from {@link topKey} / {@link topValue} first. */
  pop(): void {
    const last = --this.size;
    const key = this.keys[last]!;
    const value = this.values[last]!;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= last) break;
      if (child + 1 < last && this.keys[child + 1]! < this.keys[child]!) child++;
      if (this.keys[child]! >= key) break;
      this.keys[i] = this.keys[child]!;
      this.values[i] = this.values[child]!;
      i = child;
    }
    this.keys[i] = key;
    this.values[i] = value;
  }
  topKey = () => this.keys[0]!;
  topValue = () => this.values[0]!;
}

/** Distance from p to the segment ab (all in one flat array: offsets of the three points). */
function segmentDistance(px: number, py: number, pz: number, c: Float32Array, a: number, b: number): number {
  const ax = c[a]!;
  const ay = c[a + 1]!;
  const az = c[a + 2]!;
  const abx = c[b]! - ax;
  const aby = c[b + 1]! - ay;
  const abz = c[b + 2]! - az;
  const ab2 = abx * abx + aby * aby + abz * abz;
  let t = ab2 > 0 ? ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / ab2 : 0;
  t = Math.min(1, Math.max(0, t));
  return Math.hypot(px - ax - t * abx, py - ay - t * aby, pz - az - t * abz);
}

/**
 * How deep inside its area each triangle of one part lies (#453): the distance from the triangle's centre to the edge of
 * the area, along the surface. The edge is every mesh edge that only one triangle of the part has (the border with
 * another colour, or a hole of the mesh); UV seams do not count (the corners are welded by position). The nearest
 * border edge is found by spreading from the border over the part's edges (Dijkstra), the distance to it is straight
 * (a chord on a curved surface). `null` for a closed part (no border: a whole sphere).
 */
function interiorDepth(
  coords: Float32Array,
  members: Int32Array,
  weld: Int32Array,
  firstSlot: Int32Array,
  vertices: number,
): Float64Array | null {
  const edgeKey = (a: number, b: number) => (a < b ? a * vertices + b : b * vertices + a);
  const uses = new Map<number, number>();
  for (const t of members)
    for (let k = 0; k < 3; k++) {
      const a = weld[t * 3 + k]!;
      const b = weld[t * 3 + ((k + 1) % 3)]!;
      if (a === b) continue;
      const key = edgeKey(a, b);
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  // Adjacency of the part's vertices (compressed rows) and the border's vertices.
  const degree = new Int32Array(vertices + 1);
  const border = new Uint8Array(vertices);
  let anyBorder = false;
  for (const [key, count] of uses) {
    const a = Math.floor(key / vertices);
    const b = key - a * vertices;
    degree[a]!++;
    degree[b]!++;
    if (count === 1) {
      border[a] = 1;
      border[b] = 1;
      anyBorder = true;
    }
  }
  if (!anyBorder) return null;
  const startOf = new Int32Array(vertices + 1);
  for (let v = 0; v < vertices; v++) startOf[v + 1] = startOf[v]! + degree[v]!;
  const fill = startOf.slice(0, vertices);
  const next = new Int32Array(startOf[vertices]!);
  for (const key of uses.keys()) {
    const a = Math.floor(key / vertices);
    const b = key - a * vertices;
    next[fill[a]!++] = b;
    next[fill[b]!++] = a;
  }
  // Each vertex carries the border edge nearest to it found so far and its straight distance to that edge, handed on
  // along the part's edges (the propagation of the nearest site): unlike summed edge lengths, a grid's staircase
  // does not make diagonal directions deeper than straight ones.
  const borderEdges: number[] = [];
  for (const [key, count] of uses) if (count === 1) borderEdges.push(Math.floor(key / vertices), key % vertices);
  const at = (v: number) => firstSlot[v]! * 3;
  const depth = new Float64Array(vertices).fill(Infinity);
  const site = new Int32Array(vertices).fill(-1);
  const heap = new DistanceHeap();
  for (let e = 0; e < borderEdges.length; e += 2)
    for (const v of [borderEdges[e]!, borderEdges[e + 1]!])
      if (depth[v] !== 0) {
        depth[v] = 0;
        site[v] = e;
        heap.push(0, v);
      }
  while (heap.size) {
    const d = heap.topKey();
    const v = heap.topValue();
    heap.pop();
    if (d > depth[v]!) continue;
    const e = site[v]!;
    const a = at(borderEdges[e]!);
    const b = at(borderEdges[e + 1]!);
    for (let k = startOf[v]!; k < startOf[v + 1]!; k++) {
      const w = next[k]!;
      const q = at(w);
      const nd = segmentDistance(coords[q]!, coords[q + 1]!, coords[q + 2]!, coords, a, b);
      if (nd < depth[w]!) {
        depth[w] = nd;
        site[w] = e;
        heap.push(nd, w);
      }
    }
  }
  const third = 1 / 3;
  const out = new Float64Array(members.length);
  members.forEach((t, m) => {
    const o = t * 9;
    const cx = (coords[o]! + coords[o + 3]! + coords[o + 6]!) * third;
    const cy = (coords[o + 1]! + coords[o + 4]! + coords[o + 7]!) * third;
    const cz = (coords[o + 2]! + coords[o + 5]! + coords[o + 8]!) * third;
    let best = Infinity;
    for (let k = 0; k < 3; k++) {
      const p = o + k * 3;
      const e = site[weld[t * 3 + k]!]!;
      if (e >= 0) {
        const viaCorner = segmentDistance(cx, cy, cz, coords, at(borderEdges[e]!), at(borderEdges[e + 1]!));
        if (viaCorner < best) best = viaCorner;
      }
      const a = weld[t * 3 + k]!;
      const b = weld[t * 3 + ((k + 1) % 3)]!;
      if (a !== b && uses.get(edgeKey(a, b)) === 1) {
        const straight = segmentDistance(cx, cy, cz, coords, p, o + ((k + 1) % 3) * 3);
        if (straight < best) best = straight;
      }
    }
    out[m] = best;
  });
  return out;
}

/**
 * Anchor of one area from its triangles' corners (9 floats each), #286 and #453: the largest connected part, the point
 * deepest inside it (farthest from the area's edge along the surface; of the nearly deepest ones the one nearest the
 * part's centroid, so an elongated area is labelled in its middle), and alternatives spread over the deep inside of the
 * part (farthest-point sampling among the triangles at least {@link DEEP_SHARE} as deep as the deepest), so that a ring
 * or a tube has a candidate on every side and none of them sits on the edge. A closed part (no edge at all) falls back
 * to the surface point nearest its centroid and alternatives spread over all of it.
 */
function anchorOf(coords: Float32Array, count: number) {
  const at = (t: number, k: number) => t * 9 + k * 3;
  // Surface of every triangle and of the whole area.
  const areaOf = new Float64Array(count);
  let surface = 0;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < coords.length; i++) {
    const c = coords[i]!;
    if (c < min) min = c;
    if (c > max) max = c;
  }
  for (let t = 0; t < count; t++) {
    const o = t * 9;
    const abx = coords[o + 3]! - coords[o]!;
    const aby = coords[o + 4]! - coords[o + 1]!;
    const abz = coords[o + 5]! - coords[o + 2]!;
    const acx = coords[o + 6]! - coords[o]!;
    const acy = coords[o + 7]! - coords[o + 1]!;
    const acz = coords[o + 8]! - coords[o + 2]!;
    areaOf[t] = Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) / 2;
    surface += areaOf[t]!;
  }

  // Corners welded by position (on a grid of a millionth of the extent): one vertex id per corner slot. Connected parts:
  // triangles sharing a vertex.
  const quantum = Math.max((max - min) * 1e-6, 1e-12);
  const { find, union } = unionFind(count);
  let capacity = 16;
  while (capacity < count * 6) capacity *= 2;
  const table = new Int32Array(capacity).fill(-1);
  const mask = capacity - 1;
  const weld = new Int32Array(count * 3);
  const firstSlot = new Int32Array(count * 3);
  let vertices = 0;
  for (let slot = 0; slot < count * 3; slot++) {
    const o = slot * 3;
    const qx = Math.round(coords[o]! / quantum);
    const qy = Math.round(coords[o + 1]! / quantum);
    const qz = Math.round(coords[o + 2]! / quantum);
    let h = (Math.imul(qx | 0, 73856093) ^ Math.imul(qy | 0, 19349663) ^ Math.imul(qz | 0, 83492791)) & mask;
    for (;;) {
      const other = table[h]!;
      if (other < 0) {
        table[h] = slot;
        weld[slot] = vertices;
        firstSlot[vertices++] = slot;
        break;
      }
      const p = other * 3;
      if (
        Math.round(coords[p]! / quantum) === qx &&
        Math.round(coords[p + 1]! / quantum) === qy &&
        Math.round(coords[p + 2]! / quantum) === qz
      ) {
        weld[slot] = weld[other]!;
        union(Math.floor(slot / 3), Math.floor(other / 3));
        break;
      }
      h = (h + 1) & mask;
    }
  }
  // The part with the largest surface (the first one met wins a tie, like the focus's stable sort).
  const sums = new Float64Array(count);
  for (let t = 0; t < count; t++) sums[find(t)]! += areaOf[t]!;
  const seen = new Uint8Array(count);
  let root = find(0);
  let best = -Infinity;
  for (let t = 0; t < count; t++) {
    const r = find(t);
    if (seen[r]) continue;
    seen[r] = 1;
    if (sums[r]! > best) {
      best = sums[r]!;
      root = r;
    }
  }

  // Centroid and mean normal of the part.
  let total = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  const third = 1 / 3;
  // The triangles of the part, once (every later pass walks these, not all triangles through `find`).
  let size = 0;
  for (let t = 0; t < count; t++) if (find(t) === root) size++;
  const members = new Int32Array(size);
  for (let t = 0, m = 0; t < count; t++) if (find(t) === root) members[m++] = t;
  const first = members[0]!;
  for (const t of members) {
    const o = at(t, 0);
    const abx = coords[o + 3]! - coords[o]!;
    const aby = coords[o + 4]! - coords[o + 1]!;
    const abz = coords[o + 5]! - coords[o + 2]!;
    const acx = coords[o + 6]! - coords[o]!;
    const acy = coords[o + 7]! - coords[o + 1]!;
    const acz = coords[o + 8]! - coords[o + 2]!;
    const px = aby * acz - abz * acy;
    const py = abz * acx - abx * acz;
    const pz = abx * acy - aby * acx;
    const area = Math.hypot(px, py, pz) / 2;
    cx += (coords[o]! + coords[o + 3]! + coords[o + 6]!) * third * area;
    cy += (coords[o + 1]! + coords[o + 4]! + coords[o + 7]!) * third * area;
    cz += (coords[o + 2]! + coords[o + 5]! + coords[o + 8]!) * third * area;
    nx += px;
    ny += py;
    nz += pz;
    total += area;
  }
  let centroid: Vec3 = [cx, cy, cz];
  if (total > 0) centroid = scale(centroid, 1 / total);
  else centroid = [coords[at(first, 0)]!, coords[at(first, 0) + 1]!, coords[at(first, 0) + 2]!];

  const centres = new Float64Array(size * 3);
  for (let m = 0; m < size; m++) {
    const o = at(members[m]!, 0);
    centres[m * 3] = (coords[o]! + coords[o + 3]! + coords[o + 6]!) * third;
    centres[m * 3 + 1] = (coords[o + 1]! + coords[o + 4]! + coords[o + 7]!) * third;
    centres[m * 3 + 2] = (coords[o + 2]! + coords[o + 5]! + coords[o + 8]!) * third;
  }
  const centreOf = (m: number): Vec3 => [centres[m * 3]!, centres[m * 3 + 1]!, centres[m * 3 + 2]!];
  const toCentroid = (m: number) =>
    Math.hypot(centres[m * 3]! - centroid[0], centres[m * 3 + 1]! - centroid[1], centres[m * 3 + 2]! - centroid[2]);

  const depth = interiorDepth(coords, members, weld, firstSlot, vertices);
  let target: Vec3;
  let targetTriangle: number;
  /** Members the alternatives are chosen from: the deep inside of the part (or all of a closed part). */
  let pool: Int32Array;
  if (depth) {
    let deepest = 0;
    for (const d of depth) if (d > deepest) deepest = d;
    // Of the triangles (nearly) as deep as the deepest, the one nearest the centroid: the middle of an elongated area.
    let chosen = -1;
    let nearest = Infinity;
    for (let m = 0; m < size; m++) {
      if (depth[m]! < PLATEAU_SHARE * deepest) continue;
      const d = toCentroid(m);
      if (d < nearest) {
        nearest = d;
        chosen = m;
      }
    }
    target = centreOf(chosen);
    targetTriangle = members[chosen]!;
    let deep = 0;
    for (const d of depth) if (d >= DEEP_SHARE * deepest) deep++;
    pool = new Int32Array(deep);
    for (let m = 0, k = 0; m < size; m++) if (depth[m]! >= DEEP_SHARE * deepest) pool[k++] = m;
  } else {
    // A closed part: the surface point nearest the centroid. A triangle whose bounding sphere cannot beat the best so
    // far is skipped without the closest-point arithmetic (it could not win: the first of equal distances is kept).
    target = [coords[at(first, 0)]!, coords[at(first, 0) + 1]!, coords[at(first, 0) + 2]!];
    targetTriangle = first;
    let nearest = Infinity;
    for (const t of members) {
      const o = at(t, 0);
      const mx = (coords[o]! + coords[o + 3]! + coords[o + 6]!) * third;
      const my = (coords[o + 1]! + coords[o + 4]! + coords[o + 7]!) * third;
      const mz = (coords[o + 2]! + coords[o + 5]! + coords[o + 8]!) * third;
      let reach = 0;
      for (let k = 0; k < 3; k++)
        reach = Math.max(
          reach,
          Math.hypot(coords[o + k * 3]! - mx, coords[o + k * 3 + 1]! - my, coords[o + k * 3 + 2]! - mz),
        );
      const lowerBound = Math.hypot(mx - centroid[0], my - centroid[1], mz - centroid[2]) - reach;
      if (lowerBound > nearest * (1 + 1e-9) + 1e-12) continue;
      const q = closestOnTriangle(
        centroid,
        [coords[o]!, coords[o + 1]!, coords[o + 2]!],
        [coords[o + 3]!, coords[o + 4]!, coords[o + 5]!],
        [coords[o + 6]!, coords[o + 7]!, coords[o + 8]!],
      );
      const d = length(sub(q, centroid));
      if (d < nearest) {
        nearest = d;
        target = q;
        targetTriangle = t;
      }
    }
    pool = Int32Array.from({ length: size }, (_v, m) => m);
  }

  // Like the focus: a closed area has normals that cancel out, then the normal of the surface at the target.
  const sum: Vec3 = [nx, ny, nz];
  let normal = normalize(sum);

  // The surface normals at the target and at the alternative places (below): the area-weighted mean over the triangles
  // of the part around the place (within three edge lengths of its triangle), not the one triangle's normal – a
  // scan's noisy surface tilts single triangles. All of them in one pass over the part.
  const t0 = at(targetTriangle, 0);

  // More places to attach the callout (farthest-point sampling of the deep triangles' centres): one anchor is
  // arbitrary for a ring or a tube (every point of its middle line is as deep as any other) and may sit on the far side
  // of the model; the viewer picks one that faces the camera.
  /** The places that need a surface normal: the target first, then the alternatives. */
  const places: { tri: number; point: Vec3 }[] = [{ tri: targetTriangle, point: target }];
  const gap = new Float64Array(pool.length).fill(Infinity);
  const minSpread = Math.max(max - min, 1e-12) * 1e-3;
  let lx = target[0];
  let ly = target[1];
  let lz = target[2];
  for (let n = 0; n < ALTERNATIVE_ANCHORS; n++) {
    let far = -1;
    let farGap = 0;
    for (let k = 0; k < pool.length; k++) {
      const m = pool[k]!;
      const dx = centres[m * 3]! - lx;
      const dy = centres[m * 3 + 1]! - ly;
      const dz = centres[m * 3 + 2]! - lz;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < gap[k]!) gap[k] = d;
      if (gap[k]! > farGap) {
        farGap = gap[k]!;
        far = m;
      }
    }
    if (far < 0 || farGap < minSpread * minSpread) break;
    lx = centres[far * 3]!;
    ly = centres[far * 3 + 1]!;
    lz = centres[far * 3 + 2]!;
    places.push({ tri: members[far]!, point: [lx, ly, lz] });
  }
  const reachOf = places.map(({ tri }) => {
    const e = at(tri, 0);
    return (
      3 *
      Math.max(
        Math.hypot(coords[e + 3]! - coords[e]!, coords[e + 4]! - coords[e + 1]!, coords[e + 5]! - coords[e + 2]!),
        Math.hypot(coords[e + 6]! - coords[e]!, coords[e + 7]! - coords[e + 1]!, coords[e + 8]! - coords[e + 2]!),
        Math.hypot(coords[e + 6]! - coords[e + 3]!, coords[e + 7]! - coords[e + 4]!, coords[e + 8]! - coords[e + 5]!),
      )
    );
  });
  const reach2 = reachOf.map((r) => r * r);
  const sums3 = new Float64Array(places.length * 3);
  for (let m = 0; m < size; m++) {
    const t = members[m]!;
    const cx3 = centres[m * 3]!;
    const cy3 = centres[m * 3 + 1]!;
    const cz3 = centres[m * 3 + 2]!;
    let px = 0;
    let py = 0;
    let pz = 0;
    let known = false;
    for (let k = 0; k < places.length; k++) {
      const q = places[k]!;
      const dx = cx3 - q.point[0];
      const dy = cy3 - q.point[1];
      const dz = cz3 - q.point[2];
      if (t !== q.tri && dx * dx + dy * dy + dz * dz > reach2[k]!) continue;
      if (!known) {
        known = true;
        const o = at(t, 0);
        const abx = coords[o + 3]! - coords[o]!;
        const aby = coords[o + 4]! - coords[o + 1]!;
        const abz = coords[o + 5]! - coords[o + 2]!;
        const acx = coords[o + 6]! - coords[o]!;
        const acy = coords[o + 7]! - coords[o + 1]!;
        const acz = coords[o + 8]! - coords[o + 2]!;
        px = aby * acz - abz * acy;
        py = abz * acx - abx * acz;
        pz = abx * acy - aby * acx;
      }
      sums3[k * 3]! += px;
      sums3[k * 3 + 1]! += py;
      sums3[k * 3 + 2]! += pz;
    }
  }
  const normalAt = (k: number) => normalize([sums3[k * 3]!, sums3[k * 3 + 1]!, sums3[k * 3 + 2]!]);
  const local = normalAt(0);
  const alternatives = places.slice(1).map((place, k) => ({ point: place.point, surfaceNormal: normalAt(k + 1) }));

  if (length(sum) <= 1e-9 * Math.max(total, 1e-30)) {
    // (the focus uses the one triangle's normal here; so does this, to stay the same as the focus)
    normal = normalize(
      cross(
        [coords[t0 + 3]! - coords[t0]!, coords[t0 + 4]! - coords[t0 + 1]!, coords[t0 + 5]! - coords[t0 + 2]!],
        [coords[t0 + 6]! - coords[t0]!, coords[t0 + 7]! - coords[t0 + 1]!, coords[t0 + 8]! - coords[t0 + 2]!],
      ),
    );
  }
  if (length(normal) === 0) normal = [0, 0, 1];
  return { target, normal, surfaceNormal: length(local) === 0 ? normal : local, surface, alternatives };
}

/**
 * The anchors of every area of one texture in one pass over the model's triangles (#286). Each triangle counts for the
 * area of its own colour (#453): the colour most of its inside shows – four samples, the UV centroid and the points
 * halfway between it and each corner, with "no area" as one of the candidates and the centroid deciding a tie. (The
 * focus's rule, two of the corners and the centroid, admitted edge triangles lying mostly outside the area, and put a
 * fifth of the alternative anchors off their own colour.) An area smaller than a triangle, which no triangle shows
 * mostly, takes the triangles where any sample or corner shows it, so it still has an anchor. The triangles of one
 * area then give its anchor ({@link anchorOf}). No occlusion – whether an anchor is visible depends on the camera and
 * is decided on the main thread. Areas without a triangle have no anchor.
 */
export function computeAreaAnchors(input: {
  meshes: readonly FocusMesh[];
  pixels: MaskPixels;
  sampling: UvSampling;
  areas: readonly AnchorArea[];
}): AreaAnchor[] {
  const { meshes, pixels, sampling, areas } = input;
  if (!areas.length || !meshes.length) return [];
  const world = meshes.map(toWorld);
  const classify = areaClassifier(pixels, sampling, areas);

  const log = new TriangleLog();
  const perArea = new Uint32Array(areas.length);
  const finite = (p: Float32Array, i0: number, i1: number, i2: number) =>
    Number.isFinite(p[i0 * 3]! + p[i0 * 3 + 1]! + p[i0 * 3 + 2]!) &&
    Number.isFinite(p[i1 * 3]! + p[i1 * 3 + 1]! + p[i1 * 3 + 2]!) &&
    Number.isFinite(p[i2 * 3]! + p[i2 * 3 + 1]! + p[i2 * 3 + 2]!);
  /** Calls `visit` with each triangle's UV corners. */
  const eachTriangle = (
    visit: (m: number, t: number, p: Float32Array, i: [number, number, number], uv: Float64Array) => void,
  ) => {
    const uv = new Float64Array(6);
    const i: [number, number, number] = [0, 0, 0];
    meshes.forEach((source, m) => {
      const uvs = source.uvs;
      const mesh = world[m]!;
      if (!uvs) return;
      for (let t = 0; t < mesh.triangles; t++) {
        for (let k = 0; k < 3; k++) {
          const c = corner(mesh, t, k);
          i[k] = c;
          uv[k * 2] = uvs[c * 2]!;
          uv[k * 2 + 1] = uvs[c * 2 + 1]!;
        }
        visit(m, t, mesh.positions, i, uv);
      }
    });
  };
  const samples = new Int32Array(4);
  const sampleInside = (uv: Float64Array) => {
    const cu = (uv[0]! + uv[2]! + uv[4]!) / 3;
    const cv = (uv[1]! + uv[3]! + uv[5]!) / 3;
    samples[0] = classify(cu, cv);
    for (let k = 0; k < 3; k++) samples[k + 1] = classify((cu + uv[k * 2]!) / 2, (cv + uv[k * 2 + 1]!) / 2);
  };
  eachTriangle((m, t, p, [i0, i1, i2], uv) => {
    sampleInside(uv);
    // The plurality of the four samples ("no area", −1, competes too); the centroid is the first, so a tie keeps it.
    let own = -1;
    let votes = 0;
    for (let k = 0; k < 4; k++) {
      const area = samples[k]!;
      let n = 0;
      for (let j = 0; j < 4; j++) if (samples[j] === area) n++;
      if (n > votes) {
        own = area;
        votes = n;
      }
    }
    if (own < 0 || !finite(p, i0, i1, i2)) return;
    log.add(m, t, own);
    perArea[own]!++;
  });
  if (perArea.some((n) => n === 0)) {
    // Areas smaller than a triangle: every triangle any sample or corner of which shows them.
    const seen = new Int32Array(8);
    eachTriangle((m, t, p, [i0, i1, i2], uv) => {
      sampleInside(uv);
      for (let k = 0; k < 4; k++) seen[k] = samples[k]!;
      for (let k = 0; k < 3; k++) seen[4 + k] = classify(uv[k * 2]!, uv[k * 2 + 1]!);
      seen[7] = -1;
      for (let k = 0; k < 7; k++) {
        const area = seen[k]!;
        if (area < 0 || perArea[area] !== 0 || seen.indexOf(area) < k) continue;
        if (!finite(p, i0, i1, i2)) return;
        log.add(m, t, area);
      }
    });
    perArea.fill(0);
    for (let i = 0; i < log.size; i++) perArea[log.area(i)]!++;
  }

  // Group the triangles by area (counting sort over the log), then one area at a time.
  const starts = new Uint32Array(areas.length + 1);
  for (let i = 0; i < areas.length; i++) starts[i + 1] = starts[i]! + perArea[i]!;
  const fill = starts.slice(0, areas.length);
  const order = new Uint32Array(log.size);
  for (let i = 0; i < log.size; i++) order[fill[log.area(i)]!++] = i;

  const out: AreaAnchor[] = [];
  areas.forEach((area, a) => {
    const count = perArea[a]!;
    if (!count) return;
    const coords = new Float32Array(count * 9);
    for (let n = 0; n < count; n++) {
      const entry = order[starts[a]! + n]!;
      const mesh = world[log.mesh(entry)]!;
      const t = log.triangle(entry);
      for (let k = 0; k < 3; k++) {
        const i = corner(mesh, t, k) * 3;
        coords[n * 9 + k * 3] = mesh.positions[i]!;
        coords[n * 9 + k * 3 + 1] = mesh.positions[i + 1]!;
        coords[n * 9 + k * 3 + 2] = mesh.positions[i + 2]!;
      }
    }
    const { target, normal, surfaceNormal, surface, alternatives } = anchorOf(coords, count);
    out.push({
      key: area.key,
      point: clean(target),
      normal: clean(normal),
      surfaceNormal: clean(surfaceNormal),
      alternatives: alternatives.map((a) => ({ point: clean(a.point), surfaceNormal: clean(a.surfaceNormal) })),
      surface,
      triangles: count,
    });
  });
  return out;
}

/** The worker's anchors request (#286): one texture's areas, the model's meshes and the mask pixels. */
export interface AnchorsRequest {
  kind: 'anchors';
  meshes: FocusMesh[];
  sampling: UvSampling;
  areas: AnchorArea[];
  /** RGBA of the mask texture. */
  maskData: ArrayBuffer;
  width: number;
  height: number;
}

/**
 * The answer carries the meshes back: the request transfers their buffers (no copy of a large model), the main thread
 * gets them back with the answer and keeps them for the next request. `areaIndex` is the texture's area-index image
 * (#453), transferred too.
 */
export type AnchorsResponse =
  | { anchors: AreaAnchor[]; areaIndex: AreaIndexImage; meshes: FocusMesh[] }
  | { anchorsError: string; meshes: FocusMesh[] };

export const isAnchorsRequest = (message: unknown): message is AnchorsRequest =>
  typeof message === 'object' && message !== null && (message as { kind?: unknown }).kind === 'anchors';

/** The worker's anchors handler, separate from `self` so it can be tested without a worker. */
export function handleAnchorsMessage(request: AnchorsRequest): AnchorsResponse {
  const meshes = request.meshes;
  try {
    const pixels = { data: new Uint8ClampedArray(request.maskData), width: request.width, height: request.height };
    return {
      anchors: computeAreaAnchors({ meshes, pixels, sampling: request.sampling, areas: request.areas }),
      areaIndex: buildAreaIndex(pixels, request.areas),
      meshes,
    };
  } catch (err) {
    return { anchorsError: err instanceof Error ? err.message : String(err), meshes };
  }
}

/** What the worker needs besides the mask request to compute a focus. */
export interface FocusRequest {
  meshes: FocusMesh[];
  sampling: UvSampling;
  view: FocusView;
}

/** The worker's second answer to a highlight with a focus request. */
export type FocusResponse = { focus: AreaFocus | null; correctFocus?: AreaFocus | null } | { focusError: string };

/** The worker's focus handler, separate from `self` so it can be tested without a worker. */
export function handleFocusMessage(request: MaskRequest): FocusResponse {
  try {
    const { focus, maskData, maskColorRgb, correct, width, height } = request;
    if (!focus) return { focus: null };
    const of = (data: ArrayBuffer, color: RGB) => {
      const mask = areaMaskFromPixels(new Uint8ClampedArray(data), width, height, color);
      return computeAreaFocus({ meshes: focus.meshes, mask, sampling: focus.sampling, view: focus.view });
    };
    return {
      focus: maskColorRgb ? of(maskData, maskColorRgb) : null,
      ...(correct ? { correctFocus: of(correct.maskData, correct.colorRgb) } : {}),
    };
  } catch (err) {
    return { focusError: err instanceof Error ? err.message : String(err) };
  }
}
