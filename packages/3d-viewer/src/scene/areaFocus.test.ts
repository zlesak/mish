import { describe, expect, it } from 'vitest';
import {
  areaMaskFromPixels,
  candidateDirections,
  computeAreaFocus,
  focusDistance,
  occlusionPlan,
  pickLeastOccluded,
  RAY_TEST_BUDGET,
  type AreaMask,
  type FocusMesh,
  type FocusView,
  type UvSampling,
  type Vec3,
} from './areaFocus';

// #268 "Natočení na oblast": the camera target, view direction, distance and occlusion of a highlighted area, computed
// in the mask worker from the model's world geometry and the area mask. Synthetic geometry only (no three here: the
// worker must not bundle it).

const VIEW: FocusView = { fovY: (45 * Math.PI) / 180, aspect: 1, minDistance: 0.01, maxDistance: 100 };
const SAMPLING: UvSampling = { flipY: true, wrapU: false, wrapV: false };

const len = (v: readonly number[]) => Math.hypot(v[0]!, v[1]!, v[2]!);
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const unit = (v: readonly number[]): Vec3 => {
  const l = len(v);
  return [v[0]! / l, v[1]! / l, v[2]! / l];
};

/** A `size`² mask whose pixel (x, y) – centre (u, 1 − v) with flipY – is inside when `area(u, v)` holds. */
function maskOf(area: (u: number, v: number) => boolean, size = 128): AreaMask {
  const inside = new Uint8Array(size * size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) inside[y * size + x] = area((x + 0.5) / size, 1 - (y + 0.5) / size) ? 1 : 0;
  return { inside, width: size, height: size };
}

/** A parametric grid surface as an indexed mesh with UVs (u, v) per vertex, `segments` × `rings` quads. */
function grid(
  name: string,
  surface: (u: number, v: number) => Vec3,
  segments: number,
  rings: number,
  matrix: number[] | null = null,
): FocusMesh {
  const positions = new Float32Array((segments + 1) * (rings + 1) * 3);
  const uvs = new Float32Array((segments + 1) * (rings + 1) * 2);
  for (let r = 0; r <= rings; r++)
    for (let s = 0; s <= segments; s++) {
      const i = r * (segments + 1) + s;
      const u = s / segments;
      const v = r / rings;
      positions.set(surface(u, v), i * 3);
      uvs.set([u, v], i * 2);
    }
  const index = new Uint32Array(segments * rings * 6);
  let k = 0;
  for (let r = 0; r < rings; r++)
    for (let s = 0; s < segments; s++) {
      const a = r * (segments + 1) + s;
      const b = a + segments + 1;
      index.set([a, a + 1, b, b, a + 1, b + 1], k);
      k += 6;
    }
  return { name, positions, uvs, index, matrix };
}

/** Unit sphere, v = 0 at the south pole (y = −1), v = 1 at the north pole; triangles face outwards. */
const sphere =
  (radius = 1, centre: Vec3 = [0, 0, 0]) =>
  (u: number, v: number): Vec3 => {
    const theta = 2 * Math.PI * u;
    const phi = Math.PI * (1 - v);
    return [
      centre[0] + radius * Math.sin(phi) * Math.sin(theta),
      centre[1] + radius * Math.cos(phi),
      centre[2] + radius * Math.sin(phi) * Math.cos(theta),
    ];
  };

/** A flat square in the z = `z` plane, facing +z (or −z with `back`), `size` wide, centred at (cx, cy). */
const square =
  (size: number, z: number, cx = 0, cy = 0, back = false) =>
  (u: number, v: number): Vec3 => [cx + (back ? 1 - u - 0.5 : u - 0.5) * size, cy + (v - 0.5) * size, z];

/** Closed axis-aligned box of half-size `h` around the origin as six inward-facing-agnostic quads (no UVs). */
function box(name: string, h: number): FocusMesh {
  const faces: Vec3[][] = [
    [
      [-h, -h, h],
      [h, -h, h],
      [h, h, h],
      [-h, h, h],
    ],
    [
      [-h, -h, -h],
      [-h, h, -h],
      [h, h, -h],
      [h, -h, -h],
    ],
    [
      [h, -h, -h],
      [h, h, -h],
      [h, h, h],
      [h, -h, h],
    ],
    [
      [-h, -h, -h],
      [-h, -h, h],
      [-h, h, h],
      [-h, h, -h],
    ],
    [
      [-h, h, -h],
      [-h, h, h],
      [h, h, h],
      [h, h, -h],
    ],
    [
      [-h, -h, -h],
      [h, -h, -h],
      [h, -h, h],
      [-h, -h, h],
    ],
  ];
  const positions = new Float32Array(faces.flat(2));
  const index = new Uint32Array(faces.flatMap((_f, i) => [0, 1, 2, 0, 2, 3].map((k) => i * 4 + k)));
  return { name, positions, index, uvs: null };
}

/** Does the segment from → to cross any triangle of `mesh` (independent check, brute force)? */
function segmentHits(mesh: FocusMesh, from: Vec3, to: Vec3): boolean {
  const p = (i: number): Vec3 => [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!];
  const count = mesh.index ? mesh.index.length : mesh.positions.length / 3;
  const d = sub(to, from);
  for (let t = 0; t < count; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => p(mesh.index ? mesh.index[t + k]! : t + k)) as [Vec3, Vec3, Vec3];
    const e1 = sub(b, a);
    const e2 = sub(c, a);
    const h: Vec3 = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
    const det = dot(e1, h);
    if (Math.abs(det) < 1e-12) continue;
    const s = sub(from, a);
    const u = dot(s, h) / det;
    if (u < 0 || u > 1) continue;
    const q: Vec3 = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
    const v = dot(d, q) / det;
    if (v < 0 || u + v > 1) continue;
    const tt = dot(e2, q) / det;
    if (tt > 1e-6 && tt < 1 - 1e-3) return true;
  }
  return false;
}

describe('#268 area focus: target on the surface', () => {
  it('a concave area (half a ring around a sphere): the target lies on the surface, not at the centroid inside', () => {
    // Band v ∈ [0.35, 0.65] over half the circumference (θ ∈ [0, π]): its area-weighted centroid lies deep inside the
    // sphere (|c| ≈ 0.6), which is where the old code aimed the camera.
    const mesh = grid('koule', sphere(), 64, 32);
    const mask = maskOf((u, v) => u < 0.5 && v > 0.35 && v < 0.65);
    const focus = computeAreaFocus({ meshes: [mesh], mask, sampling: SAMPLING, view: VIEW })!;

    expect(focus).not.toBeNull();
    expect(len(focus.target)).toBeGreaterThan(0.98); // on the unit sphere (chords of a 64-gon: ≥ 0.9988)
    expect(len(focus.target)).toBeLessThanOrEqual(1.0001);
    expect(Math.abs(focus.target[1])).toBeLessThan(0.46); // inside the band (|y| ≤ cos 0.35π)
    expect(focus.target[0]).toBeGreaterThan(0); // the half with θ ∈ [0, π] has x ≥ 0
    expect(dot(focus.normal, unit(focus.target))).toBeGreaterThan(0.9); // facing the camera outwards
    expect(focus.occluded).toBe(false);
  });

  it('a two-part area: target, normal and size come from the larger part', () => {
    // A large cap around +x and a small one around +y (half the angular size): the normal of both together would point
    // between them (≈ (0.89, 0.45, 0)); the larger part alone faces +x.
    const mesh = grid('koule', sphere(), 96, 48);
    const capX = (u: number, v: number) => {
      const p = sphere()(u, v);
      return p[0] > Math.cos(0.5);
    };
    const capY = (u: number, v: number) => sphere()(u, v)[1] > Math.cos(0.3);
    const focus = computeAreaFocus({
      meshes: [mesh],
      mask: maskOf((u, v) => capX(u, v) || capY(u, v), 256),
      sampling: SAMPLING,
      view: VIEW,
    })!;

    expect(focus.parts).toBe(2);
    expect(focus.normal[0]).toBeGreaterThan(0.97);
    expect(Math.abs(focus.normal[1])).toBeLessThan(0.1);
    expect(focus.target[0]).toBeGreaterThan(0.95);
    expect(focus.radius).toBeLessThan(0.7); // the large cap only (chord ≈ 0.48), not both caps (≈ 1.4)
  });

  it('the normal is the area-weighted mean over the area, not the normal of one triangle (an L-shaped fold)', () => {
    // Panel A (1 × 1, facing +z) and panel B (1 × 0.5, facing −x) meet along the edge x = 0.5: one connected area whose
    // mean normal is (−0.5, 0, 1) normalised; every single triangle faces either +z or −x.
    const panelA = grid('a', (u, v) => [u - 0.5, v - 0.5, 0], 4, 4);
    const panelB = grid('b', (u, v) => [0.5, v - 0.5, u * 0.5], 4, 4);
    const focus = computeAreaFocus({
      meshes: [panelA, panelB],
      mask: maskOf(() => true),
      sampling: SAMPLING,
      view: VIEW,
    })!;

    expect(focus.parts).toBe(1);
    const expected = unit([-0.5, 0, 1]);
    expect(dot(focus.normal, expected)).toBeGreaterThan(0.9999);
  });

  it('a multi-mesh model: the area on the first mesh (moved by its matrix) is found, the last mesh has none', () => {
    const moved = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1]; // translation (5, 0, 0), column-major like three
    const withArea = grid('oblast', square(1, 0), 8, 8, moved);
    const other = grid('zbytek', square(1, 0, 0, 3), 8, 8);
    other.uvs!.fill(0.95); // samples outside the area
    const focus = computeAreaFocus({
      meshes: [withArea, other],
      mask: maskOf((u) => u < 0.9),
      sampling: SAMPLING,
      view: VIEW,
    })!;

    expect(focus.target[0]).toBeGreaterThan(4.4);
    expect(focus.target[0]).toBeLessThan(5.6);
    expect(Math.abs(focus.target[1])).toBeLessThan(0.6);
    expect(focus.normal).toEqual([0, 0, 1]);
  });

  it('a mirrored mesh (world matrix with a negative determinant) keeps its outward normal (DEVCR M1)', () => {
    // three renders a mirrored mesh with the winding flipped (front face CW), so its visible front is unchanged.
    const mirrorX = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const flat = computeAreaFocus({
      meshes: [grid('deska', square(1, 0), 4, 4, mirrorX)],
      mask: maskOf(() => true),
      sampling: SAMPLING,
      view: VIEW,
    })!;
    expect(flat.normal).toEqual([0, 0, 1]);

    // A small area at z ≈ +1 on a sphere mirrored in x is still at z ≈ +1: the camera stays outside, in front of it.
    const ball = grid('koule', sphere(), 48, 24, mirrorX);
    const focus = computeAreaFocus({
      meshes: [ball],
      mask: maskOf((u, v) => sphere()(u, v)[2] > 0.95),
      sampling: SAMPLING,
      view: VIEW,
    })!;
    expect(dot(focus.normal, unit(focus.target))).toBeGreaterThan(0.99);
    expect(focus.position[2]).toBeGreaterThan(1);
    expect(focus.occluded).toBe(false);
  });

  it('a model over 10 000 triangles: the area in triangles past the 10 000th still gives its own normal', () => {
    // 128 × 64 quads = 16 384 triangles; the area is the north cap, the last rings of the index (> 15 000).
    const mesh = grid('detail', sphere(), 128, 64);
    expect(mesh.index!.length / 3).toBeGreaterThan(10_000);
    const focus = computeAreaFocus({
      meshes: [mesh],
      mask: maskOf((_u, v) => v > 0.92),
      sampling: SAMPLING,
      view: VIEW,
    })!;

    expect(focus.triangles).toBeGreaterThan(0);
    expect(focus.normal[1]).toBeGreaterThan(0.99);
    expect(focus.target[1]).toBeGreaterThan(0.95);
    // Orbit controls keep +y up: the camera is tilted off the exact pole, still from above.
    expect(focus.direction[1]).toBeGreaterThan(0.99);
    expect(focus.direction[1]).toBeLessThan(1);
  });

  it('no triangle of the area: no focus', () => {
    const mesh = grid('koule', sphere(), 16, 8);
    expect(computeAreaFocus({ meshes: [mesh], mask: maskOf(() => false), sampling: SAMPLING, view: VIEW })).toBeNull();
    expect(computeAreaFocus({ meshes: [], mask: maskOf(() => true), sampling: SAMPLING, view: VIEW })).toBeNull();
  });
});

describe('#268 area focus: the mask in UV space', () => {
  it('a triangle belongs to the area when at least two of its corners and centroid fall inside', () => {
    // One triangle; mask 2 × 1: left pixel inside. Corners u = 0.2, 0.3 inside, 0.9 outside → in (3 of 4 with the
    // centroid u ≈ 0.47); corners 0.2, 0.9, 0.9 → out (1 of 4, centroid 0.67).
    const tri = (us: number[]): FocusMesh => ({
      name: 't',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      index: null,
      uvs: new Float32Array(us.flatMap((u) => [u, 0.5])),
    });
    const mask = { inside: Uint8Array.from([1, 0]), width: 2, height: 1 };
    expect(computeAreaFocus({ meshes: [tri([0.2, 0.3, 0.9])], mask, sampling: SAMPLING, view: VIEW })).not.toBeNull();
    expect(computeAreaFocus({ meshes: [tri([0.2, 0.9, 0.9])], mask, sampling: SAMPLING, view: VIEW })).toBeNull();
  });

  it('flipY picks the image row: v = 0.9 is the top row with flipY (three default), the bottom row without (glTF)', () => {
    const mesh: FocusMesh = {
      name: 't',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      index: null,
      uvs: new Float32Array([0.5, 0.9, 0.5, 0.9, 0.5, 0.9]),
    };
    const topRowOnly = { inside: Uint8Array.from([1, 0]), width: 1, height: 2 };
    const focus = (flipY: boolean) =>
      computeAreaFocus({ meshes: [mesh], mask: topRowOnly, sampling: { ...SAMPLING, flipY }, view: VIEW });
    expect(focus(true)).not.toBeNull();
    expect(focus(false)).toBeNull();
  });

  it('builds the mask from the area colour with the painting tolerance and alpha threshold of the highlight', () => {
    const pixels = Uint8ClampedArray.from([250, 3, 4, 255, 255, 0, 0, 5, 0, 255, 0, 255, 230, 0, 0, 255]);
    expect(Array.from(areaMaskFromPixels(pixels, 4, 1, { r: 255, g: 0, b: 0 }).inside)).toEqual([1, 0, 0, 0]);
  });
});

describe('#268 area focus: distance from the area size', () => {
  it('the area fills half the smaller field of view; twice the size, twice the distance', () => {
    const d = focusDistance(0.5, VIEW);
    // atan(r / d) = half of the half-angle: the area's bounding sphere spans half the view.
    expect(Math.atan(0.5 / d)).toBeCloseTo(VIEW.fovY / 4, 6);
    expect(focusDistance(1, VIEW)).toBeCloseTo(2 * d, 6);
  });

  it('a portrait view uses the narrower horizontal field of view', () => {
    const portrait = { ...VIEW, aspect: 0.5 };
    const halfH = Math.atan(Math.tan(VIEW.fovY / 2) * 0.5);
    expect(Math.atan(0.5 / focusDistance(0.5, portrait))).toBeCloseTo(halfH / 2, 6);
    expect(focusDistance(0.5, portrait)).toBeGreaterThan(focusDistance(0.5, VIEW));
  });

  it('is clamped to the orbit limits (minDistance / maxDistance)', () => {
    expect(focusDistance(1e-6, { ...VIEW, minDistance: 0.3 })).toBe(0.3);
    expect(focusDistance(1e4, { ...VIEW, maxDistance: 40 })).toBe(40);
  });

  it('the focus places the camera at that distance along the chosen direction', () => {
    const mesh = grid('deska', square(2, 0), 4, 4);
    const focus = computeAreaFocus({ meshes: [mesh], mask: maskOf(() => true), sampling: SAMPLING, view: VIEW })!;
    expect(focus.distance).toBeCloseTo(focusDistance(focus.radius, VIEW), 6);
    expect(len(sub(focus.position, focus.target))).toBeCloseTo(focus.distance, 4);
    expect(dot(unit(sub(focus.position, focus.target)), focus.direction)).toBeCloseTo(1, 6);
  });
});

describe('#268 area focus: occlusion', () => {
  it('an area hidden behind another part along its normal is viewed from another direction around the normal', () => {
    const area = grid('oblast', square(1, 0), 6, 6);
    const shield = grid('stit', square(1.2, 0.3), 2, 2);
    shield.uvs = null;
    const focus = computeAreaFocus({
      meshes: [area, shield],
      mask: maskOf(() => true),
      sampling: SAMPLING,
      view: { ...VIEW, minDistance: 2 },
    })!;

    expect(focus.occluded).toBe(false);
    expect(focus.occlusion).toBe(0);
    expect(dot(focus.direction, focus.normal)).toBeLessThan(Math.cos((20 * Math.PI) / 180)); // not along the normal
    expect(dot(focus.direction, focus.normal)).toBeGreaterThan(0); // still in front of the area
    expect(segmentHits(shield, focus.position, focus.target)).toBe(false);
    expect(focus.occluders).toEqual([]);
  });

  it('an unoccluded area is viewed along its normal', () => {
    const area = grid('oblast', square(1, 0), 6, 6);
    const focus = computeAreaFocus({ meshes: [area], mask: maskOf(() => true), sampling: SAMPLING, view: VIEW })!;
    expect(focus.direction).toEqual([0, 0, 1]);
    expect(focus.occluded).toBe(false);
  });

  it('the far side of a curved area is not occlusion: a hemisphere is visible, though its rim is beyond the horizon', () => {
    // From the camera above the north pole the sphere's own bulge hides the rim of the northern hemisphere; the rim
    // faces away from the camera, so it is not expected to be seen and does not make the area "occluded".
    const mesh = grid('koule', sphere(), 48, 24);
    const focus = computeAreaFocus({
      meshes: [mesh],
      mask: maskOf((_u, v) => v > 0.5),
      sampling: SAMPLING,
      view: VIEW,
    })!;
    expect(focus.normal[1]).toBeGreaterThan(0.99);
    expect(focus.occluded).toBe(false);
  });

  it('an area enclosed on all sides: the least occluded direction, reported as occluded with the occluder named', () => {
    const area = grid('thalamus', square(0.5, 0), 4, 4);
    const focus = computeAreaFocus({
      meshes: [area, box('lebka', 1)],
      mask: maskOf(() => true),
      sampling: SAMPLING,
      view: { ...VIEW, minDistance: 3 },
    })!;

    expect(focus.occluded).toBe(true);
    expect(focus.occlusion).toBe(1);
    expect(focus.occluders).toEqual(['lebka']);
    expect(focus.direction).toEqual([0, 0, 1]); // all equal: the first candidate, the normal
  });

  it('the least occluded candidate wins; ties go to the one closer to the normal (earlier)', () => {
    expect(pickLeastOccluded([1, 0.5, 0.25, 0.25, 0.75])).toBe(2);
    expect(pickLeastOccluded([0.4, 0.4])).toBe(0);
    expect(pickLeastOccluded([])).toBe(-1);
  });

  it('candidate directions: the normal first, then bounded rings around it, all within 90° of the normal', () => {
    const n = unit([0.2, 0.3, 0.9]);
    const dirs = candidateDirections(n);
    expect(dirs[0]!.map((c) => +c.toFixed(9))).toEqual(n.map((c) => +c.toFixed(9)));
    expect(dirs.length).toBeLessThanOrEqual(19);
    expect(dirs.length).toBeGreaterThan(6);
    for (const d of dirs) {
      expect(len(d)).toBeCloseTo(1, 9);
      expect(dot(d, n)).toBeGreaterThan(0.2);
    }
    // The angles to the normal never decrease (rings tried from the closest).
    const angles = dirs.map((d) => Math.acos(Math.min(1, dot(d, n))));
    for (let i = 1; i < angles.length; i++) expect(angles[i]!).toBeGreaterThanOrEqual(angles[i - 1]! - 1e-9);
  });

  it('the ray work stays within a budget on huge models: fewer samples, then fewer candidates, never none', () => {
    expect(occlusionPlan(1_000)).toEqual({ samples: 9, candidates: 19 });
    const big = occlusionPlan(2_000_000);
    expect(big.samples * big.candidates * 2_000_000).toBeLessThanOrEqual(RAY_TEST_BUDGET);
    expect(big.samples).toBeGreaterThanOrEqual(1);
    const huge = occlusionPlan(50_000_000);
    expect(huge).toEqual({ samples: 1, candidates: 7 });
  });
});
