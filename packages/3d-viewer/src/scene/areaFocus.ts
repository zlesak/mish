import {
  chooseView,
  framingOf,
  occlusionGrid,
  viewCandidates,
  viewDistance,
  type Framing,
  type ViewSample,
} from './areaView';
import { ALPHA_THRESHOLD, colorMatch } from './textureMask';
import type { RGB } from './types';
import { maskPixel, type UvSampling } from './uvSampling';
import { add, clean, closestOnTriangle, cross, dot, length, normalize, scale, sub, type Vec3 } from './vec3';
import { corner, toWorld, type FocusMesh, type WorldMesh } from './worldMesh';

/**
 * Where the camera looks at a highlighted area (#268 "Natočení na oblast", #1001). Pure functions over plain typed
 * arrays, so they run in the mask worker (no `three` there: the worker is an isolated script, @mish/mf-config) and in
 * unit tests.
 *
 * - The camera looks at the middle of a compact model, at a long one on its longest axis level with the area
 *   ({@link framingOf}), so turning goes around the model's middle and an end stays in the window.
 * - Direction: chosen from points of the whole area ({@link chooseView}, ./areaView.ts): the present or the default view
 *   when the area is well visible in it, else the direction that shows the most of it.
 * - Distance: {@link viewDistance}.
 * - Occlusion: rays from the camera to sample points of what should be seen, against every triangle of the model; what
 *   blocks them is reported. When no direction shows the area (it is inside the model), a bounded set of directions
 *   around its mean normal is tried and the least occluded one wins.
 */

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
  /** Directions of the views worth keeping (from the model to the camera): the present one, the default one. */
  preferred?: readonly Vec3[];
}

export interface AreaFocus {
  /** A point on the surface of the area's largest part. */
  target: Vec3;
  /** What the camera looks at and turns around: see {@link framingOf}. */
  look: Vec3;
  framing: Framing;
  /** Area-weighted mean normal of the area's largest part. */
  normal: Vec3;
  /** Unit vector from `look` to the camera. */
  direction: Vec3;
  distance: number;
  /** `look + direction · distance`. */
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

/** Camera distance from the area at which a sphere of `radius` spans {@link FOCUS_FILL} of the narrower half field of view. */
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

/** Most points of an area the view is chosen by. */
const MAX_VIEW_SAMPLES = 384;
/** A part smaller than this share of its area does not ask for a view of its own. */
const MIN_PART_SHARE = 0.05;
/** The chosen and the correct area of a result in one view: a tie goes to the correct one. */
const CORRECT_SHARE = 0.6;

const centreOf = (tris: AreaTriangles, t: number): Vec3 =>
  scale(add(add(vertexOf(tris, t, 0), vertexOf(tris, t, 1)), vertexOf(tris, t, 2)), 1 / 3);

/** Points of one area, evenly by surface; every part worth one gets some. */
function viewSamples(tris: AreaTriangles, parts: readonly number[][], share: number, firstPart: number): ViewSample[] {
  const surfaces = parts.map((part) => part.reduce((sum, t) => sum + triangleArea(tris, t), 0));
  const total = surfaces.reduce((sum, a) => sum + a, 0);
  const out: ViewSample[] = [];
  if (!(total > 0)) return out;
  parts.forEach((part, p) => {
    const whole = surfaces[p]! / total;
    if (!(whole > 0)) return;
    const count = Math.min(MAX_VIEW_SAMPLES, Math.max(whole < MIN_PART_SHARE ? 1 : 12, Math.round(whole * 256)));
    let passed = 0;
    let at = 0;
    for (const t of part) {
      passed += triangleArea(tris, t);
      let taken = 0;
      while (at < count && ((at + 0.5) * surfaces[p]!) / count <= passed) {
        at++;
        taken++;
      }
      if (taken === 0) continue;
      // Several points in one large triangle are spread over it.
      const [a, b, c] = [vertexOf(tris, t, 0), vertexOf(tris, t, 1), vertexOf(tris, t, 2)];
      const normal = normalize(triangleCross(tris, t));
      for (let k = 0; k < taken; k++) {
        const r = Math.sqrt((k + 0.5) / taken);
        const q = (k * 0.618034 + 0.5) % 1;
        const point =
          taken === 1 ? centreOf(tris, t) : add(add(scale(a, 1 - r), scale(b, r * (1 - q))), scale(c, r * q));
        out.push({
          point,
          normal,
          weight: (share * whole) / count,
          part: whole < MIN_PART_SHARE ? -1 : firstPart + p,
        });
      }
    }
  });
  return out;
}

/** The middle of the model's box and the radius of the sphere around it. */
function middleOf(world: readonly WorldMesh[]) {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const mesh of world)
    for (let i = 0; i < mesh.positions.length; i++) {
      const c = mesh.positions[i]!;
      const k = i % 3;
      if (c < min[k]!) min[k] = c;
      if (c > max[k]!) max[k] = c;
    }
  const centre: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const size = sub(max, min);
  return { centre, size, radius: Math.max(length(size) / 2, 1e-9) };
}

/** The model as every focus of one highlight needs it. */
export function prepareModel(meshes: readonly FocusMesh[]) {
  const world = meshes.map(toWorld);
  return {
    meshes,
    world,
    triangles: world.reduce((sum, m) => sum + m.triangles, 0),
    ...middleOf(world),
    hidden: occlusionGrid(world),
  };
}

export type PreparedModel = ReturnType<typeof prepareModel>;

/**
 * The whole focus: area triangles of every mesh, the direction that shows them, the distance. With `also` (the chosen
 * area beside the correct one of a result) the direction shows both where one can; the rest describes the area of
 * `mask`. `null` when no triangle shows that area.
 */
export function computeAreaFocus(input: {
  meshes: readonly FocusMesh[];
  mask: AreaMask;
  sampling: UvSampling;
  view: FocusView;
  also?: AreaMask | undefined;
  model?: PreparedModel | undefined;
}): AreaFocus | null {
  const model = input.model ?? prepareModel(input.meshes);
  const { world, centre, radius: modelRadius } = model;
  const areaOf = (mask: AreaMask) => {
    const tris = collectAreaTriangles(input.meshes, world, mask, input.sampling);
    return tris.count === 0 ? null : { tris, parts: connectedParts(tris) };
  };
  const area = areaOf(input.mask);
  if (!area) return null;
  const { tris, parts } = area;
  const part = parts[0]!;
  const { target, normal, radius } = describePart(tris, part);

  const other = input.also ? areaOf(input.also) : null;
  const samples = viewSamples(tris, parts, other ? CORRECT_SHARE : 1, 0);
  if (other) samples.push(...viewSamples(other.tris, other.parts, 1 - CORRECT_SHARE, parts.length));

  const preferred = (input.view.preferred ?? []).filter((d) => length(d) > 0).map((d) => offPole(normalize(d)));
  // Seen from about where the camera will stand.
  const eye = { centre, distance: focusDistance(modelRadius * 0.6, input.view) };
  // In a result the correct area stays well visible; the chosen one is added only where that holds.
  const must = other ? viewSamples(tris, parts, 1, 0) : undefined;
  const chosen = chooseView(samples, model.hidden, preferred, [offPole(normal), ...viewCandidates()], eye, must);

  const plan = occlusionPlan(model.triangles);
  const rays: Sample[] = [];
  if (chosen) {
    const count = Math.min(plan.samples, chosen.seen.length);
    for (let k = 0; k < count; k++) rays.push(chosen.seen[Math.floor(((k + 0.5) * chosen.seen.length) / count)]!);
  } else {
    rays.push({ point: target, normal });
    const extra = Math.min(plan.samples - 1, part.length);
    for (let k = 0; k < extra; k++) {
      const t = part[Math.floor(((k + 0.5) * part.length) / extra)]!;
      rays.push({ point: centreOf(tris, t), normal: normalize(triangleCross(tris, t)) });
    }
  }

  const box = { centre, radius: modelRadius, size: model.size };
  const placed = (direction: Vec3, seen: readonly ViewSample[]) => {
    const { framing, look } = framingOf(seen, direction, box, { point: target, radius });
    const distance = viewDistance(framing, input.view);
    return { framing, look, distance, position: add(look, scale(direction, distance)) };
  };

  const candidates = chosen ? [chosen.direction] : candidateDirections(normal).slice(0, plan.candidates).map(offPole);
  const scores: number[] = [];
  const blockers: Set<number>[] = [];
  for (const direction of candidates) {
    const result = occlusionFrom(world, placed(direction, chosen?.seen ?? []).position, rays);
    scores.push(result.occlusion);
    blockers.push(result.occluders);
    if (result.occlusion === 0) break;
  }
  const best = pickLeastOccluded(scores);
  const direction = candidates[best]!;
  const occlusion = scores[best]!;
  const { framing, look, distance, position } = placed(direction, chosen?.seen ?? []);
  return {
    target: clean(target),
    look: clean(look),
    framing,
    normal: clean(normal),
    direction: clean(direction),
    distance,
    position: clean(position),
    radius,
    parts: parts.length,
    triangles: tris.count,
    occluded: occlusion > 0,
    occlusion,
    occluders: occlusion > 0 ? [...blockers[best]!].sort((a, b) => a - b).map((m) => world[m]!.name) : [],
  };
}
