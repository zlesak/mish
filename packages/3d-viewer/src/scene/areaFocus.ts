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
  /** Triangles of the area (all parts). */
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
function maskPixel(width: number, height: number, sampling: UvSampling, u: number, v: number): number {
  if (!Number.isFinite(u) || !Number.isFinite(v)) return -1;
  const uu = sampling.wrapU ? u - Math.floor(u) : Math.min(1, Math.max(0, u));
  const vv = sampling.wrapV ? v - Math.floor(v) : Math.min(1, Math.max(0, v));
  const x = Math.min(width - 1, Math.floor(uu * width));
  const row = sampling.flipY ? (1 - vv) * height : vv * height;
  const y = Math.min(height - 1, Math.max(0, Math.floor(row)));
  return y * width + x;
}

function sampleMask(mask: AreaMask, sampling: UvSampling, u: number, v: number): boolean {
  const pixel = maskPixel(mask.width, mask.height, sampling, u, v);
  return pixel >= 0 && mask.inside[pixel] === 1;
}

/**
 * Triangles whose texture lies in the area: at least two of four samples (the three UV corners and the UV centroid)
 * fall on area pixels. The centroid catches a small area inside one large triangle's corner pair.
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
  meshes.forEach((source, m) => {
    const uvs = source.uvs;
    const mesh = world[m]!;
    if (!uvs) return;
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
      let hits = 0;
      if (sampleMask(mask, sampling, u0, v0)) hits++;
      if (sampleMask(mask, sampling, u1, v1)) hits++;
      if (sampleMask(mask, sampling, u2, v2)) hits++;
      if (hits < 2 && sampleMask(mask, sampling, (u0 + u1 + u2) / 3, (v0 + v1 + v2) / 3)) hits++;
      if (hits < 2) continue;
      const p = mesh.positions;
      const values = [...point(p, i0), ...point(p, i1), ...point(p, i2)];
      if (!values.every(Number.isFinite)) continue;
      coords.push(...values);
      meshOf.push(m);
      triangleOf.push(t);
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
 * Where an area's callout (#286) is attached: a point on the model's surface, found like the target of the area focus
 * (the surface point of the area's largest connected part nearest its centroid). `normal` is the mean normal of that
 * part, as the focus has it; it is wrong for a ring or a tube (the normals cancel out), so what decides whether the
 * point faces the camera is `surfaceNormal`, the normal of the triangle the point lies on. `surface` is the area's
 * whole surface (every part), the callouts' priority.
 */
export interface AreaAnchor {
  key: string;
  point: Vec3;
  normal: Vec3;
  /** The normal of the model's surface at `point` (the triangle it lies on, front side). */
  surfaceNormal: Vec3;
  /**
   * Other places on the same part to attach the callout, spread over it (at most {@link ALTERNATIVE_ANCHORS}). A ring
   * or a tube has no single natural anchor, and the one above may face away from the camera: the viewer takes the
   * first of `point` and these that faces it.
   */
  alternatives?: readonly { point: Vec3; surfaceNormal: Vec3 }[];
  surface: number;
  /** Triangles of the area (all parts). */
  triangles: number;
}

/** RGBA pixels of a mask texture, row by row from the top. */
export interface MaskPixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Most alternative anchors per area (#286). */
export const ALTERNATIVE_ANCHORS = 7;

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

/** Anchor of one area from its triangles' corners (9 floats each): same arithmetic as the focus, no allocations per triangle. */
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

  // Connected parts: triangles sharing a vertex position (welded on a grid of a millionth of the extent).
  const quantum = Math.max((max - min) * 1e-6, 1e-12);
  const { find, union } = unionFind(count);
  let capacity = 16;
  while (capacity < count * 6) capacity *= 2;
  const table = new Int32Array(capacity).fill(-1);
  const mask = capacity - 1;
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
        break;
      }
      const p = other * 3;
      if (
        Math.round(coords[p]! / quantum) === qx &&
        Math.round(coords[p + 1]! / quantum) === qy &&
        Math.round(coords[p + 2]! / quantum) === qz
      ) {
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

  // The surface point nearest the centroid. A triangle whose bounding sphere cannot beat the best so far is skipped
  // without the closest-point arithmetic (it could not win: the first of equal distances is kept).
  let target: Vec3 = [coords[at(first, 0)]!, coords[at(first, 0) + 1]!, coords[at(first, 0) + 2]!];
  let targetTriangle = first;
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

  // Like the focus: a closed area has normals that cancel out, then the normal of the surface at the target.
  const sum: Vec3 = [nx, ny, nz];
  let normal = normalize(sum);

  // The surface normals at the target and at the alternative places (below): the area-weighted mean over the triangles
  // of the part around the place (within three edge lengths of its triangle), not the one triangle's normal – a
  // scan's noisy surface tilts single triangles. All of them in one pass over the part.
  const t0 = at(targetTriangle, 0);

  // More places to attach the callout (farthest-point sampling of the part's triangle centres): one anchor is
  // arbitrary for a ring or a tube (every point of the ring is as near the centroid as any other) and may sit on the
  // far side of the model; the viewer picks the one that faces the camera.
  const centres = new Float64Array(size * 3);
  for (let m = 0; m < size; m++) {
    const o = at(members[m]!, 0);
    centres[m * 3] = (coords[o]! + coords[o + 3]! + coords[o + 6]!) * third;
    centres[m * 3 + 1] = (coords[o + 1]! + coords[o + 4]! + coords[o + 7]!) * third;
    centres[m * 3 + 2] = (coords[o + 2]! + coords[o + 5]! + coords[o + 8]!) * third;
  }
  /** The places that need a surface normal: the target first, then the alternatives. */
  const places: { tri: number; point: Vec3 }[] = [{ tri: targetTriangle, point: target }];
  const gap = new Float64Array(size).fill(Infinity);
  const minSpread = Math.max(max - min, 1e-12) * 1e-3;
  let lx = target[0];
  let ly = target[1];
  let lz = target[2];
  for (let n = 0; n < ALTERNATIVE_ANCHORS; n++) {
    let far = -1;
    let farGap = 0;
    for (let m = 0; m < size; m++) {
      const dx = centres[m * 3]! - lx;
      const dy = centres[m * 3 + 1]! - ly;
      const dz = centres[m * 3 + 2]! - lz;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < gap[m]!) gap[m] = d;
      if (gap[m]! > farGap) {
        farGap = gap[m]!;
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
 * The anchors of every area of one texture in one pass over the model's triangles (#286): each triangle is classified
 * by the mask colour at its corners and centroid (the rule of {@link computeAreaFocus}: two of four samples), the
 * triangles of one area are then handled exactly like the focus handles them. No occlusion – whether an anchor is
 * hidden depends on the camera and is decided on the main thread. Areas without a triangle have no anchor.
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

  // Mask colour → area index, remembered per distinct colour (a mask has few) so the pixel scan stays cheap.
  const byColour = new Map<number, number>();
  const classify = (u: number, v: number): number => {
    const pixel = maskPixel(pixels.width, pixels.height, sampling, u, v);
    if (pixel < 0) return -1;
    const p = pixel * 4;
    if ((pixels.data[p + 3] ?? 0) <= ALPHA_THRESHOLD) return -1;
    const r = pixels.data[p] ?? 0;
    const g = pixels.data[p + 1] ?? 0;
    const b = pixels.data[p + 2] ?? 0;
    const key = (r << 16) | (g << 8) | b;
    let found = byColour.get(key);
    if (found === undefined) {
      found = areas.findIndex((area) => colorMatch(r, g, b, area.color.r, area.color.g, area.color.b));
      byColour.set(key, found);
    }
    return found;
  };

  const log = new TriangleLog();
  const perArea = new Uint32Array(areas.length);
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
      const c0 = classify(u0, v0);
      const c1 = classify(u1, v1);
      const c2 = classify(u2, v2);
      let centre = -2;
      let finite = -1;
      for (let k = 0; k < 3; k++) {
        const area = k === 0 ? c0 : k === 1 ? c1 : c2;
        // Each distinct area once, in the order of the corners.
        if (area < 0 || (k > 0 && area === c0) || (k > 1 && area === c1)) continue;
        let hits = (c0 === area ? 1 : 0) + (c1 === area ? 1 : 0) + (c2 === area ? 1 : 0);
        if (hits < 2) {
          if (centre === -2) centre = classify((u0 + u1 + u2) / 3, (v0 + v1 + v2) / 3);
          if (centre === area) hits++;
        }
        if (hits < 2) continue;
        if (finite < 0)
          finite =
            Number.isFinite(p[i0 * 3]! + p[i0 * 3 + 1]! + p[i0 * 3 + 2]!) &&
            Number.isFinite(p[i1 * 3]! + p[i1 * 3 + 1]! + p[i1 * 3 + 2]!) &&
            Number.isFinite(p[i2 * 3]! + p[i2 * 3 + 1]! + p[i2 * 3 + 2]!)
              ? 1
              : 0;
        if (!finite) break;
        log.add(m, t, area);
        perArea[area]!++;
      }
    }
  });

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
 * gets them back with the answer and keeps them for the next request.
 */
export type AnchorsResponse =
  { anchors: AreaAnchor[]; meshes: FocusMesh[] } | { anchorsError: string; meshes: FocusMesh[] };

export const isAnchorsRequest = (message: unknown): message is AnchorsRequest =>
  typeof message === 'object' && message !== null && (message as { kind?: unknown }).kind === 'anchors';

/** The worker's anchors handler, separate from `self` so it can be tested without a worker. */
export function handleAnchorsMessage(request: AnchorsRequest): AnchorsResponse {
  const meshes = request.meshes;
  try {
    const pixels = { data: new Uint8ClampedArray(request.maskData), width: request.width, height: request.height };
    return {
      anchors: computeAreaAnchors({ meshes, pixels, sampling: request.sampling, areas: request.areas }),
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
export type FocusResponse = { focus: AreaFocus | null } | { focusError: string };

/** The worker's focus handler, separate from `self` so it can be tested without a worker. */
export function handleFocusMessage(request: MaskRequest): FocusResponse {
  try {
    const { focus, maskData, maskColorRgb, width, height } = request;
    if (!focus || !maskColorRgb) return { focus: null };
    const mask = areaMaskFromPixels(new Uint8ClampedArray(maskData), width, height, maskColorRgb);
    return { focus: computeAreaFocus({ meshes: focus.meshes, mask, sampling: focus.sampling, view: focus.view }) };
  } catch (err) {
    return { focusError: err instanceof Error ? err.message : String(err) };
  }
}
