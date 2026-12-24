import { areaOfPixel, type AnchorArea, type MaskPixels } from './areaIndex';
import { interiorDepth } from './interiorDepth';
import { maskPixel, type UvSampling } from './uvSampling';
import { clean, closestOnTriangle, cross, length, normalize, scale, sub, type Vec3 } from './vec3';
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
