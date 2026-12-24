import { areaOfPixel, type AnchorArea, type MaskPixels } from './areaIndex';
import { interiorDepth } from './interiorDepth';
import { maskPixel, type UvSampling } from './uvSampling';
import { clean, closestOnTriangle, length, normalize, scale, sub, type Vec3 } from './vec3';
import { corner, toWorld, type FocusMesh } from './worldMesh';

/** Where the callouts of the areas are attached (#286, #453). Runs in the mask worker, as ./areaFocus.ts does. */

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

// The steps of one area's anchor ({@link anchorOf}). Those that read the triangles take them as `coords` (9 floats
// each, the three corners).

/** Offset of triangle `t`, corner `k` in `coords`. */
const at = (t: number, k: number) => t * 9 + k * 3;

/** The three numbers from offset `o`: a corner in `coords`, or an entry of a flat list of vectors. */
const vecAt = (a: ArrayLike<number>, o: number): Vec3 => [a[o]!, a[o + 1]!, a[o + 2]!];

/** The cross product of the edges of the triangle at offset `o`, into `out`: its normal, twice its surface long. */
function crossInto(coords: Float32Array, o: number, out: Float64Array): void {
  const abx = coords[o + 3]! - coords[o]!;
  const aby = coords[o + 4]! - coords[o + 1]!;
  const abz = coords[o + 5]! - coords[o + 2]!;
  const acx = coords[o + 6]! - coords[o]!;
  const acy = coords[o + 7]! - coords[o + 1]!;
  const acz = coords[o + 8]! - coords[o + 2]!;
  out[0] = aby * acz - abz * acy;
  out[1] = abz * acx - abx * acz;
  out[2] = abx * acy - aby * acx;
}

/** How large the area is: its highest coordinate minus its lowest, all three axes taken together. */
function extentOf(coords: Float32Array): number {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < coords.length; i++) {
    const c = coords[i]!;
    if (c < min) min = c;
    if (c > max) max = c;
  }
  return max - min;
}

/** Surface of every triangle and of the whole area. */
function triangleSurfaces(coords: Float32Array, count: number) {
  const areaOf = new Float64Array(count);
  const n = new Float64Array(3);
  let surface = 0;
  for (let t = 0; t < count; t++) {
    crossInto(coords, t * 9, n);
    areaOf[t] = Math.hypot(n[0]!, n[1]!, n[2]!) / 2;
    surface += areaOf[t]!;
  }
  return { areaOf, surface };
}

/** Corners welded by position. */
interface Welded {
  /** The vertex of every corner slot (`triangle * 3 + corner`). */
  weld: Int32Array;
  /** The first corner slot of every vertex. */
  firstSlot: Int32Array;
  vertices: number;
}

/** Welds corners that fall on the same point of a grid of `quantum`. */
function weldCorners(coords: Float32Array, quantum: number): Welded {
  const slots = coords.length / 3;
  let capacity = 16;
  while (capacity < slots * 2) capacity *= 2;
  const table = new Int32Array(capacity).fill(-1);
  const mask = capacity - 1;
  const weld = new Int32Array(slots);
  const firstSlot = new Int32Array(slots);
  let vertices = 0;
  for (let slot = 0; slot < slots; slot++) {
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
        break;
      }
      h = (h + 1) & mask;
    }
  }
  return { weld, firstSlot, vertices };
}

/**
 * The triangles of the connected part (triangles sharing a vertex) with the largest surface; the first one met wins a
 * tie, like the focus's stable sort.
 */
function largestPart({ weld, firstSlot }: Welded, areaOf: Float64Array): Int32Array {
  const count = areaOf.length;
  const { find, union } = unionFind(count);
  for (let slot = 0; slot < count * 3; slot++) {
    const first = firstSlot[weld[slot]!]!;
    if (first !== slot) union(Math.floor(slot / 3), Math.floor(first / 3));
  }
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
  let size = 0;
  for (let t = 0; t < count; t++) if (find(t) === root) size++;
  const members = new Int32Array(size);
  for (let t = 0, m = 0; t < count; t++) if (find(t) === root) members[m++] = t;
  return members;
}

/** The centre of every triangle of the part, three numbers each, in the order of `members`. */
function triangleCentres(coords: Float32Array, members: Int32Array): Float64Array {
  const third = 1 / 3;
  const centres = new Float64Array(members.length * 3);
  for (let m = 0; m < members.length; m++) {
    const o = at(members[m]!, 0);
    for (let k = 0; k < 3; k++) centres[m * 3 + k] = (coords[o + k]! + coords[o + 3 + k]! + coords[o + 6 + k]!) * third;
  }
  return centres;
}

/** A part as a whole: its surface, its surface-weighted centroid and the sum of its triangles' normals. */
interface PartMoments {
  total: number;
  centroid: Vec3;
  normalSum: Vec3;
}

function partMoments(
  coords: Float32Array,
  members: Int32Array,
  centres: Float64Array,
  areaOf: Float64Array,
): PartMoments {
  let total = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  const n = new Float64Array(3);
  for (let m = 0; m < members.length; m++) {
    const t = members[m]!;
    crossInto(coords, at(t, 0), n);
    const area = areaOf[t]!;
    cx += centres[m * 3]! * area;
    cy += centres[m * 3 + 1]! * area;
    cz += centres[m * 3 + 2]! * area;
    nx += n[0]!;
    ny += n[1]!;
    nz += n[2]!;
    total += area;
  }
  const centroid: Vec3 = total > 0 ? scale([cx, cy, cz], 1 / total) : vecAt(coords, at(members[0]!, 0));
  return { total, centroid, normalSum: [nx, ny, nz] };
}

/** A place on the part a callout can be attached to. */
interface Place {
  triangle: number;
  point: Vec3;
}

/** Where the anchor goes. */
interface Target extends Place {
  /** Members (indices into the part) the alternatives are chosen from. */
  pool: Int32Array;
}

/**
 * The target of a part with an edge, from the depth of its triangles: of those (nearly) as deep as the deepest, the one
 * nearest the centroid – the middle of an elongated area. The alternatives come from the deep inside of the part.
 */
function deepTarget(depth: Float64Array, members: Int32Array, centres: Float64Array, centroid: Vec3): Target {
  const size = members.length;
  let deepest = 0;
  for (const d of depth) if (d > deepest) deepest = d;
  let chosen = -1;
  let nearest = Infinity;
  for (let m = 0; m < size; m++) {
    if (depth[m]! < PLATEAU_SHARE * deepest) continue;
    const d = Math.hypot(
      centres[m * 3]! - centroid[0],
      centres[m * 3 + 1]! - centroid[1],
      centres[m * 3 + 2]! - centroid[2],
    );
    if (d < nearest) {
      nearest = d;
      chosen = m;
    }
  }
  let deep = 0;
  for (const d of depth) if (d >= DEEP_SHARE * deepest) deep++;
  const pool = new Int32Array(deep);
  for (let m = 0, k = 0; m < size; m++) if (depth[m]! >= DEEP_SHARE * deepest) pool[k++] = m;
  return { point: vecAt(centres, chosen * 3), triangle: members[chosen]!, pool };
}

/**
 * The target of a closed part (no edge at all): the surface point nearest its centroid, and alternatives from all of
 * it. A triangle whose bounding sphere cannot beat the best so far is skipped without the closest-point arithmetic (it
 * could not win: the first of equal distances is kept).
 */
function closedPartTarget(coords: Float32Array, members: Int32Array, centres: Float64Array, centroid: Vec3): Target {
  let triangle = members[0]!;
  let point = vecAt(coords, at(triangle, 0));
  let nearest = Infinity;
  for (let m = 0; m < members.length; m++) {
    const t = members[m]!;
    const o = at(t, 0);
    const mx = centres[m * 3]!;
    const my = centres[m * 3 + 1]!;
    const mz = centres[m * 3 + 2]!;
    let reach = 0;
    for (let k = 0; k < 3; k++)
      reach = Math.max(
        reach,
        Math.hypot(coords[o + k * 3]! - mx, coords[o + k * 3 + 1]! - my, coords[o + k * 3 + 2]! - mz),
      );
    const lowerBound = Math.hypot(mx - centroid[0], my - centroid[1], mz - centroid[2]) - reach;
    if (lowerBound > nearest * (1 + 1e-9) + 1e-12) continue;
    const q = closestOnTriangle(centroid, vecAt(coords, o), vecAt(coords, o + 3), vecAt(coords, o + 6));
    const d = length(sub(q, centroid));
    if (d < nearest) {
      nearest = d;
      point = q;
      triangle = t;
    }
  }
  return { point, triangle, pool: Int32Array.from({ length: members.length }, (_v, m) => m) };
}

/**
 * The places of the callout: the target first, then at most {@link ALTERNATIVE_ANCHORS} more, spread over the pool
 * (farthest-point sampling of the triangles' centres) and at least `minSpread` apart. One anchor is arbitrary for a
 * ring or a tube (every point of its middle line is as deep as any other) and may sit on the far side of the model; the
 * viewer picks one that faces the camera.
 */
function spreadPlaces(target: Target, members: Int32Array, centres: Float64Array, minSpread: number): Place[] {
  const { pool } = target;
  const places: Place[] = [target];
  const gap = new Float64Array(pool.length).fill(Infinity);
  let last = target.point;
  for (let n = 0; n < ALTERNATIVE_ANCHORS; n++) {
    let far = -1;
    let farGap = 0;
    for (let k = 0; k < pool.length; k++) {
      const m = pool[k]!;
      const dx = centres[m * 3]! - last[0];
      const dy = centres[m * 3 + 1]! - last[1];
      const dz = centres[m * 3 + 2]! - last[2];
      const d = dx * dx + dy * dy + dz * dz;
      if (d < gap[k]!) gap[k] = d;
      if (gap[k]! > farGap) {
        farGap = gap[k]!;
        far = m;
      }
    }
    if (far < 0 || farGap < minSpread * minSpread) break;
    last = vecAt(centres, far * 3);
    places.push({ triangle: members[far]!, point: last });
  }
  return places;
}

/**
 * The surface normal at every place: the area-weighted mean over the triangles of the part around it (within three edge
 * lengths of its triangle), not the one triangle's normal – a scan's noisy surface tilts single triangles. All places
 * in one pass over the part. A zero vector where the normals cancel out.
 */
function surfaceNormals(
  coords: Float32Array,
  members: Int32Array,
  centres: Float64Array,
  places: readonly Place[],
): Vec3[] {
  const reachOf = places.map(({ triangle }) => {
    const [a, b, c] = [0, 1, 2].map((k) => vecAt(coords, at(triangle, k))) as [Vec3, Vec3, Vec3];
    return 3 * Math.max(length(sub(b, a)), length(sub(c, a)), length(sub(c, b)));
  });
  const reach2 = reachOf.map((r) => r * r);
  const sums = new Float64Array(places.length * 3);
  const n = new Float64Array(3);
  for (let m = 0; m < members.length; m++) {
    const t = members[m]!;
    const cx = centres[m * 3]!;
    const cy = centres[m * 3 + 1]!;
    const cz = centres[m * 3 + 2]!;
    let known = false;
    for (let k = 0; k < places.length; k++) {
      const q = places[k]!;
      const dx = cx - q.point[0];
      const dy = cy - q.point[1];
      const dz = cz - q.point[2];
      if (t !== q.triangle && dx * dx + dy * dy + dz * dz > reach2[k]!) continue;
      if (!known) {
        known = true;
        crossInto(coords, at(t, 0), n);
      }
      sums[k * 3]! += n[0]!;
      sums[k * 3 + 1]! += n[1]!;
      sums[k * 3 + 2]! += n[2]!;
    }
  }
  return places.map((_place, k) => normalize(vecAt(sums, k * 3)));
}

/**
 * The part's mean normal. Like the focus: a closed area has normals that cancel out, then it is the normal of the one
 * triangle at the target (to stay the same as the focus), and +z when that triangle has none.
 */
function partNormal(coords: Float32Array, { total, normalSum }: PartMoments, triangle: number): Vec3 {
  let normal = normalize(normalSum);
  if (length(normalSum) <= 1e-9 * Math.max(total, 1e-30)) {
    const n = new Float64Array(3);
    crossInto(coords, at(triangle, 0), n);
    normal = normalize(vecAt(n, 0));
  }
  if (length(normal) === 0) normal = [0, 0, 1];
  return normal;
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
  const extent = extentOf(coords);
  const { areaOf, surface } = triangleSurfaces(coords, count);
  // Welded on a grid of a millionth of the extent.
  const welded = weldCorners(coords, Math.max(extent * 1e-6, 1e-12));
  const members = largestPart(welded, areaOf);
  const centres = triangleCentres(coords, members);
  const moments = partMoments(coords, members, centres, areaOf);
  const depth = interiorDepth(coords, members, welded.weld, welded.firstSlot, welded.vertices);
  const target = depth
    ? deepTarget(depth, members, centres, moments.centroid)
    : closedPartTarget(coords, members, centres, moments.centroid);
  const places = spreadPlaces(target, members, centres, Math.max(extent, 1e-12) * 1e-3);
  const normals = surfaceNormals(coords, members, centres, places);
  const local = normals[0]!;
  const alternatives = places.slice(1).map((place, k) => ({ point: place.point, surfaceNormal: normals[k + 1]! }));
  const normal = partNormal(coords, moments, target.triangle);
  return { target: target.point, normal, surfaceNormal: length(local) === 0 ? normal : local, surface, alternatives };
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
