import { describe, expect, it } from 'vitest';
import {
  areaMaskFromPixels,
  buildAreaIndex,
  candidateDirections,
  computeAreaAnchors,
  computeAreaFocus,
  handleAnchorsMessage,
  isAnchorsRequest,
  focusDistance,
  occlusionPlan,
  pickLeastOccluded,
  RAY_TEST_BUDGET,
  type AnchorsRequest,
  type AreaMask,
  type FocusMesh,
  type FocusView,
  type MaskPixels,
  type UvSampling,
  type Vec3,
} from '../../src/scene/areaFocus';
import { cpuMsOf } from '../cpu';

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
    // One triangle small enough to be judged whole; the mask's left half is inside. Corners u = 0.49, 0.495 inside,
    // 0.52 outside → in (3 of 4 with the centroid u ≈ 0.50); corners 0.49, 0.52, 0.52 → out (1 of 4, centroid 0.51).
    const tri = (us: number[]): FocusMesh => ({
      name: 't',
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      index: null,
      uvs: new Float32Array(us.flatMap((u) => [u, 0.5])),
    });
    const mask = maskOf((u) => u < 0.502, 1000);
    expect(
      computeAreaFocus({ meshes: [tri([0.49, 0.495, 0.52])], mask, sampling: SAMPLING, view: VIEW }),
    ).not.toBeNull();
    expect(computeAreaFocus({ meshes: [tri([0.49, 0.52, 0.52])], mask, sampling: SAMPLING, view: VIEW })).toBeNull();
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

// #286 area callouts: the anchors of every area of a texture, computed in one pass in the same worker.
describe('#286 area anchors', () => {
  type Colour = { r: number; g: number; b: number };
  const RED: Colour = { r: 255, g: 0, b: 0 };
  const BLUE: Colour = { r: 0, g: 0, b: 255 };
  const GREEN: Colour = { r: 0, g: 255, b: 0 };

  /** RGBA pixels of a `size`² mask: the colour at (u, v) (v up, as the focus tests' masks), `null` = transparent. */
  function pixelsOf(colourAt: (u: number, v: number) => Colour | null, size = 128): MaskPixels {
    const data = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const c = colourAt((x + 0.5) / size, 1 - (y + 0.5) / size);
        if (c) data.set([c.r, c.g, c.b, 255], (y * size + x) * 4);
      }
    return { data, width: size, height: size };
  }

  const ball = () => grid('koule', sphere(), 48, 24);

  it('every area of the texture gets a point on the surface and an outward normal', () => {
    const pixels = pixelsOf((_u, v) => (v > 0.5 ? RED : BLUE));
    const anchors = computeAreaAnchors({
      meshes: [ball()],
      pixels,
      sampling: SAMPLING,
      areas: [
        { key: 'north', color: RED },
        { key: 'south', color: BLUE },
      ],
    });
    expect(anchors.map((a) => a.key)).toEqual(['north', 'south']);
    const [north, south] = anchors;
    // On the unit sphere (the mesh's chords lie just inside it) and facing outwards.
    for (const a of anchors) expect(len(a.point)).toBeGreaterThan(0.95);
    expect(north!.normal[1]).toBeGreaterThan(0.5);
    expect(south!.normal[1]).toBeLessThan(-0.5);
    expect(north!.point[1]).toBeGreaterThan(0);
    expect(south!.point[1]).toBeLessThan(0);
  });

  it("gives each area the focus's mean normal direction and a point on its own part", () => {
    const meshes = [ball()];
    const colourAt = (u: number, v: number) =>
      u < 0.25 && v > 0.3 && v < 0.7 ? RED : u > 0.5 && u < 0.7 ? GREEN : null;
    const pixels = pixelsOf(colourAt);
    const anchors = computeAreaAnchors({
      meshes,
      pixels,
      sampling: SAMPLING,
      areas: [
        { key: 'red', color: RED },
        { key: 'green', color: GREEN },
      ],
    });
    for (const [key, colour] of [
      ['red', RED],
      ['green', GREEN],
    ] as const) {
      const focus = computeAreaFocus({
        meshes,
        mask: areaMaskFromPixels(pixels.data, pixels.width, pixels.height, colour),
        sampling: SAMPLING,
        view: VIEW,
      })!;
      const anchor = anchors.find((a) => a.key === key)!;
      // #453: the triangles are counted by their own colour (not the focus's two-of-four rule), so the normal is the
      // same direction, not the same number, and the point is the deepest one, not the one nearest the centroid.
      expect(dot(anchor.normal, focus.normal)).toBeGreaterThan(0.99);
      expect(len(sub(anchor.point, focus.target))).toBeLessThan(focus.radius);
    }
  });

  it('an area without a triangle has no anchor; no areas, no meshes: nothing', () => {
    const pixels = pixelsOf((_u, v) => (v > 0.5 ? RED : null));
    const meshes = [ball()];
    const found = computeAreaAnchors({
      meshes,
      pixels,
      sampling: SAMPLING,
      areas: [
        { key: 'red', color: RED },
        { key: 'missing', color: GREEN },
      ],
    });
    expect(found.map((a) => a.key)).toEqual(['red']);
    expect(computeAreaAnchors({ meshes, pixels, sampling: SAMPLING, areas: [] })).toEqual([]);
    expect(computeAreaAnchors({ meshes: [], pixels, sampling: SAMPLING, areas: [{ key: 'red', color: RED }] })).toEqual(
      [],
    );
  });

  it("surface: the larger area has the larger surface (the callouts' priority)", () => {
    const pixels = pixelsOf((u, v) => (v > 0.5 ? (u < 0.2 ? BLUE : RED) : null));
    const [red, blue] = computeAreaAnchors({
      meshes: [ball()],
      pixels,
      sampling: SAMPLING,
      areas: [
        { key: 'red', color: RED },
        { key: 'blue', color: BLUE },
      ],
    });
    expect(red!.surface).toBeGreaterThan(blue!.surface);
    expect(blue!.surface).toBeGreaterThan(0);
  });

  it('the painting tolerance and alpha threshold are those of the highlight', () => {
    const near = { r: 250, g: 5, b: 4 };
    const pixels = pixelsOf((_u, v) => (v > 0.5 ? near : v < 0.2 ? { r: 255, g: 0, b: 0 } : null));
    pixels.data.forEach((_x, i) => {
      // Transparent pixels (alpha ≤ 10) of the red colour are outside every area.
      if (i % 4 === 3 && pixels.data[i - 3] === 255 && pixels.data[i] === 255) pixels.data[i] = 10;
    });
    const anchors = computeAreaAnchors({
      meshes: [ball()],
      pixels,
      sampling: SAMPLING,
      areas: [{ key: 'red', color: RED }],
    });
    expect(anchors).toHaveLength(1);
    // Only the north (near-red, opaque) counts; the transparent south does not drag the anchor down.
    expect(anchors[0]!.point[1]).toBeGreaterThan(0);
  });

  it('a multi-mesh model with a matrix and a mirrored mesh keeps outward normals', () => {
    const left = grid('levá', square(1, 0, 0, 0), 4, 4, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -2, 0, 0, 1]);
    const right = grid('pravá', square(1, 0, 0, 0), 4, 4, [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1]);
    const pixels = pixelsOf(() => RED);
    const [anchor] = computeAreaAnchors({
      meshes: [left, right],
      pixels,
      sampling: SAMPLING,
      areas: [{ key: 'red', color: RED }],
    });
    expect(anchor!.normal[2]).toBeGreaterThan(0.99);
    // Both squares are the area; the part is one of them, at x = ∓2.
    expect(Math.abs(Math.abs(anchor!.point[0]) - 2)).toBeLessThan(0.6);
  });

  it('a ring (an equator band): the mean normal cancels out, the surface normal at the anchor points outwards', () => {
    const pixels = pixelsOf((_u, v) => (Math.abs(v - 0.5) < 0.1 ? RED : null));
    const [ring] = computeAreaAnchors({
      meshes: [ball()],
      pixels,
      sampling: SAMPLING,
      areas: [{ key: 'ring', color: RED }],
    });
    const radial = ring!.point.map((c) => c / len(ring!.point));
    const along =
      ring!.surfaceNormal[0] * radial[0]! + ring!.surfaceNormal[1] * radial[1]! + ring!.surfaceNormal[2] * radial[2]!;
    expect(len(ring!.surfaceNormal)).toBeCloseTo(1, 6);
    expect(along).toBeGreaterThan(0.95);
    expect(Math.abs(ring!.surfaceNormal[1])).toBeLessThan(0.3);
  });

  it('a noisy surface: the surface normal is the mean around the anchor, not one tilted triangle', () => {
    // A flat plate whose vertices are knocked up and down by a deterministic noise of the size of the triangles.
    const noise = (u: number, v: number) => 0.45 * Math.sin(u * 1234.5 + v * 4321.7) * Math.cos(u * 987.6 - v * 321.1);
    const plate = grid('deska', (u, v) => [u * 10, v * 10, noise(u, v)], 20, 20);
    // How tilted single triangles are: the worst of them leans far away from +z.
    const index = plate.index!;
    let worst = 1;
    for (let t = 0; t < index.length / 3; t++) {
      const p = (k: number) => [0, 1, 2].map((c) => plate.positions[index[t * 3 + k]! * 3 + c]!);
      const [a, b, c] = [p(0), p(1), p(2)] as [number[], number[], number[]];
      const ab = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!];
      const ac = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
      const n = [
        ab[1]! * ac[2]! - ab[2]! * ac[1]!,
        ab[2]! * ac[0]! - ab[0]! * ac[2]!,
        ab[0]! * ac[1]! - ab[1]! * ac[0]!,
      ];
      worst = Math.min(worst, Math.abs(n[2]!) / Math.hypot(...(n as [number, number, number])));
    }
    expect(worst).toBeLessThan(0.75);
    const [anchor] = computeAreaAnchors({
      meshes: [plate],
      pixels: pixelsOf(() => RED),
      sampling: SAMPLING,
      areas: [{ key: 'red', color: RED }],
    });
    expect(len(anchor!.surfaceNormal)).toBeCloseTo(1, 6);
    expect(Math.abs(anchor!.surfaceNormal[2])).toBeGreaterThan(0.9);
  });

  it('the surface normal of a cap is the normal of the triangle at the anchor, of a mirrored mesh too', () => {
    const left = grid('levá', square(1, 0, 0, 0), 4, 4, [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1]);
    const [anchor] = computeAreaAnchors({
      meshes: [left],
      pixels: pixelsOf(() => RED),
      sampling: SAMPLING,
      areas: [{ key: 'red', color: RED }],
    });
    expect(anchor!.surfaceNormal[2]).toBeGreaterThan(0.99);
  });

  it('is fast on a large model: 200 000 triangles and 30 areas', () => {
    const big = grid('velká', sphere(), 500, 200);
    const palette = Array.from({ length: 30 }, (_v, i) => ({ r: 8 * i + 3, g: 255 - 8 * i, b: 17 * (i % 7) }));
    const pixels = pixelsOf((u, v) => palette[Math.floor(u * 6) + 5 * Math.floor(v * 5)]!, 256);
    const { value: anchors, cpuMs } = cpuMsOf(() =>
      computeAreaAnchors({
        meshes: [big],
        pixels,
        sampling: SAMPLING,
        areas: palette.map((color, i) => ({ key: `a${i}`, color })),
      }),
    );
    expect(anchors.length).toBeGreaterThan(20);
    // ~0.15 s of CPU locally; CPU time, not wall-clock (#497: 5.7 s of wall-clock on the parallel CI run).
    expect(cpuMs).toBeLessThan(5000);
  });

  it('the worker handler answers with the anchors, or with the error text', () => {
    const size = 2;
    const data = new Uint8ClampedArray(size * size * 4);
    for (let i = 0; i < size * size; i++) data.set([255, 0, 0, 255], i * 4);
    const request: AnchorsRequest = {
      kind: 'anchors',
      meshes: [
        {
          name: 'deska',
          positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          index: null,
          uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
        },
      ],
      sampling: SAMPLING,
      areas: [{ key: 'k', color: RED }],
      maskData: data.buffer,
      width: size,
      height: size,
    };
    expect(isAnchorsRequest(request)).toBe(true);
    expect(isAnchorsRequest({ mainData: 1 })).toBe(false);
    const answer = handleAnchorsMessage(request);
    expect(answer).toMatchObject({ anchors: [{ key: 'k', normal: [0, 0, 1] }] });
    const broken = handleAnchorsMessage({ ...request, meshes: [{ name: 'x' } as unknown as FocusMesh] });
    expect(broken).toHaveProperty('anchorsError');
  });
});

// #453 step 1: the anchors come from the inside of the area (the distance from its edge), not from its extremes, every
// side of a ring or a tube has one, and a triangle counts for the area of its own colour.
describe('#453 interior anchors', () => {
  type Colour = { r: number; g: number; b: number };
  const RED: Colour = { r: 255, g: 0, b: 0 };

  function pixelsOf(inside: (u: number, v: number) => boolean, size = 256): MaskPixels {
    const data = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        if (inside((x + 0.5) / size, 1 - (y + 0.5) / size)) data.set([255, 0, 0, 255], (y * size + x) * 4);
    return { data, width: size, height: size };
  }
  const anchorsOf = (meshes: FocusMesh[], inside: (u: number, v: number) => boolean) =>
    computeAreaAnchors({ meshes, pixels: pixelsOf(inside), sampling: SAMPLING, areas: [{ key: 'a', color: RED }] });
  const placesOf = (a: { point: Vec3; surfaceNormal: Vec3; alternatives?: readonly { point: Vec3 }[] }) => [
    { point: a.point, surfaceNormal: a.surfaceNormal },
    ...((a.alternatives ?? []) as { point: Vec3; surfaceNormal: Vec3 }[]),
  ];
  /** Distance (in UV) from (u, v) to the nearest point outside the area, by brute force on a fine grid. */
  const edgeDistance = (inside: (u: number, v: number) => boolean, u: number, v: number) => {
    let best = Infinity;
    const steps = 400;
    for (let i = 0; i <= steps; i++)
      for (let j = 0; j <= steps; j++) {
        const pu = i / steps;
        const pv = j / steps;
        if (!inside(pu, pv) || pu === 0 || pv === 0 || pu === 1 || pv === 1)
          best = Math.min(best, Math.hypot(pu - u, pv - v));
      }
    return best;
  };
  /** A flat 10 × 10 plate in the z = 0 plane, facing +z: (u, v) ↦ (10u, 10v, 0). */
  const plate = (segments = 40) => grid('deska', (u, v) => [u * 10, v * 10, 0], segments, segments);
  const inRange = (x: number, a: number, b: number) => x >= a && x <= b;

  it('a concave area (a C): the anchor sits deep inside it, not on the edge nearest the centroid', () => {
    // The centroid (u ≈ 0.44, v = 0.5) lies in the gap of the C; the surface point nearest it is on the edge of the
    // left bar (u = 0.3), which is where the anchor used to be. Every bar is 0.2 wide (0.1 deep); the deepest place is
    // where two bars meet (about 0.117 from the edge).
    const c = (u: number, v: number) =>
      (inRange(u, 0.1, 0.3) && inRange(v, 0.1, 0.9)) ||
      (inRange(v, 0.1, 0.3) && inRange(u, 0.1, 0.9)) ||
      (inRange(v, 0.7, 0.9) && inRange(u, 0.1, 0.9));
    const [anchor] = anchorsOf([plate()], c);
    const depth = (p: Vec3) => edgeDistance(c, p[0] / 10, p[1] / 10);
    expect(c(anchor!.point[0] / 10, anchor!.point[1] / 10)).toBe(true);
    expect(depth(anchor!.point)).toBeGreaterThan(0.09);
    expect(anchor!.alternatives!.length).toBeGreaterThanOrEqual(3);
    for (const place of anchor!.alternatives!) {
      expect(c(place.point[0] / 10, place.point[1] / 10)).toBe(true);
      expect(depth(place.point), `alternative at ${place.point.join(', ')}`).toBeGreaterThan(0.04);
    }
  });

  it('a ring (an equator band): every candidate lies in the middle of the band, and every side has one', () => {
    const band = (_u: number, v: number) => Math.abs(v - 0.5) < 0.1;
    const [ring] = anchorsOf([grid('koule', sphere(), 48, 24)], band);
    const places = placesOf(ring!);
    expect(places.length).toBeGreaterThanOrEqual(6);
    for (const { point } of places) {
      // v of the point on the sphere: 0.1 off the equator is the band's edge.
      const v = 1 - Math.acos(Math.max(-1, Math.min(1, point[1] / len(point)))) / Math.PI;
      expect(Math.abs(v - 0.5), `place at ${point.join(', ')}`).toBeLessThan(0.06);
    }
    for (let side = 0; side < 6; side++) {
      const angle = (side * Math.PI) / 3;
      const camera: Vec3 = [4 * Math.cos(angle), 0.5, 4 * Math.sin(angle)];
      const best = Math.max(...places.map((p) => dot(p.surfaceNormal, unit(sub(camera, p.point)))));
      expect(best, `side ${side * 60} degrees`).toBeGreaterThan(0.5);
    }
  });

  it('a tube (an open cylinder, all of it the area): candidates away from both rims, on every side', () => {
    const tube = grid('trubka', (u, v) => [Math.sin(2 * Math.PI * u), 4 * v - 2, Math.cos(2 * Math.PI * u)], 32, 16);
    const [anchor] = anchorsOf([tube], () => true);
    const places = placesOf(anchor!);
    expect(places.length).toBeGreaterThanOrEqual(6);
    // The rims (y = ±2) are the area's edge: the deep inside is the middle, |y| ≤ 1.
    for (const { point } of places) expect(Math.abs(point[1]), `place at ${point.join(', ')}`).toBeLessThanOrEqual(1);
    for (let side = 0; side < 6; side++) {
      const angle = (side * Math.PI) / 3;
      const camera: Vec3 = [5 * Math.sin(angle), 0, 5 * Math.cos(angle)];
      const best = Math.max(...places.map((p) => dot(p.surfaceNormal, unit(sub(camera, p.point)))));
      expect(best, `side ${side * 60} degrees`).toBeGreaterThan(0.5);
    }
  });

  it('a split area: the anchor and its alternatives are deep inside the larger part', () => {
    const split = (u: number, v: number) =>
      (inRange(u, 0.1, 0.5) && inRange(v, 0.1, 0.5)) || (inRange(u, 0.6, 0.8) && inRange(v, 0.6, 0.8));
    const [anchor] = anchorsOf([plate()], split);
    for (const { point } of placesOf(anchor!)) {
      expect(point[0] / 10).toBeLessThan(0.5);
      expect(point[1] / 10).toBeLessThan(0.5);
    }
    // The middle of the larger square (0.2 from its edge at most).
    expect(edgeDistance(split, anchor!.point[0] / 10, anchor!.point[1] / 10)).toBeGreaterThan(0.17);
  });

  it('a triangle counts for the area of its own colour: an edge triangle mostly outside is left out', () => {
    // The area's edge (u = 0.43) cuts the fifth column of triangles (u 0.4–0.5). The old rule (two of the three corners
    // and the centroid) took that column's triangles with two corners at u = 0.4: mostly outside, off the area's colour.
    const left = (u: number) => u < 0.43;
    const [anchor] = anchorsOf([plate(10)], (u) => left(u));
    expect(anchor!.triangles).toBe(4 * 10 * 2);
    for (const { point } of placesOf(anchor!)) expect(left(point[0] / 10)).toBe(true);
  });

  it("a triangle is judged by points inside it, not by its corners: dots on the grid's corners do not take it", () => {
    // A block (u < 0.3) and small dots (0.015 across) on every corner of the 10 × 10 grid: each triangle has its three
    // corners in the area but its inside (the centroid and the points halfway to the corners) out of it.
    const dot = (u: number, v: number) => Math.hypot(u - Math.round(u * 10) / 10, v - Math.round(v * 10) / 10) < 0.015;
    const [anchor] = anchorsOf([plate(10)], (u, v) => u < 0.3 || dot(u, v));
    expect(anchor!.triangles).toBe(3 * 10 * 2);
  });

  it('depth is the straight distance to the edge: on a grid, diagonal directions are not deeper (a disc)', () => {
    // Summed edge lengths along a grid's triangles make one diagonal direction up to √2 deeper than it is: the deep
    // pool would reach out along it, close to the edge. Straight distances keep every candidate deep inside the disc.
    const disc = (u: number, v: number) => Math.hypot(u - 0.5, v - 0.5) < 0.3;
    const [anchor] = anchorsOf([plate(40)], disc);
    const depth = (p: Vec3) => 0.3 - Math.hypot(p[0] / 10 - 0.5, p[1] / 10 - 0.5);
    expect(depth(anchor!.point)).toBeGreaterThan(0.27);
    for (const place of anchor!.alternatives!)
      expect(depth(place.point), `alternative at ${place.point.join(', ')}`).toBeGreaterThan(0.13);
  });

  it('an area smaller than a triangle still gets an anchor on the triangle that shows it', () => {
    const spot = (u: number, v: number) => inRange(u, 0.06, 0.11) && inRange(v, 0.06, 0.11);
    const [anchor] = anchorsOf([plate(4)], spot);
    expect(anchor).toBeDefined();
    expect(anchor!.point[0]).toBeLessThan(2.5);
    expect(anchor!.point[1]).toBeLessThan(2.5);
  });
});

describe('#453 area-index image', () => {
  it('numbers every mask pixel by its area (index + 1, 0 for none) with the tolerance and alpha threshold of the highlight', () => {
    // Four pixels, rows from the top: red, near-blue, transparent red, white.
    const data = new Uint8ClampedArray([255, 0, 0, 255, 4, 3, 250, 255, 255, 0, 0, 10, 255, 255, 255, 255]);
    const index = buildAreaIndex({ data, width: 2, height: 2 }, [
      { key: 'red', color: { r: 255, g: 0, b: 0 } },
      { key: 'blue', color: { r: 0, g: 0, b: 255 } },
    ]);
    expect(index).toMatchObject({ width: 2, height: 2, channels: 1, keys: ['red', 'blue'] });
    expect([...index.data]).toEqual([1, 2, 0, 0]);
  });

  it('255 areas and more take two bytes per pixel (little-endian)', () => {
    // Only the last of 300 areas is blue.
    const areas = Array.from({ length: 300 }, (_v, i) => ({
      key: `a${i}`,
      color: { r: 0, g: 0, b: i === 299 ? 200 : 0 },
    }));
    const index = buildAreaIndex({ data: new Uint8ClampedArray([0, 0, 200, 255]), width: 1, height: 1 }, areas);
    expect(index.channels).toBe(2);
    expect([...index.data]).toEqual([300 & 255, 300 >> 8]);
  });
});

describe('area focus on a very coarse model: a triangle far bigger than the area', () => {
  // Two squares of 4 × 4 cells, front and back, each with its own half of the texture.
  const half = (name: string, z: number, back: boolean, left: number): FocusMesh => {
    const mesh = grid(name, square(2, z, 0, 0, back), 4, 4);
    for (let i = 0; i < mesh.uvs!.length; i += 2) mesh.uvs![i] = left + mesh.uvs![i]! / 2;
    return mesh;
  };
  const meshes = [half('front', 0.5, false, 0), half('back', -0.5, true, 0.5)];
  const disc = (cu: number, cv: number, r: number) => (u: number, v: number) => Math.hypot(u - cu, v - cv) < r;

  it('turns to the side of a spot that holds no two corners or centre of any triangle', () => {
    const mask = maskOf(disc(0.79, 0.3, 0.04), 256);
    const focus = computeAreaFocus({ meshes, mask, sampling: SAMPLING, view: VIEW })!;

    expect(focus).not.toBeNull();
    expect(focus.normal[2]).toBeCloseTo(-1, 5);
    expect(focus.parts).toBe(1);
    // u = 0.79 on the back half: x = (1 − 0.58 − 0.5) · 2; v = 0.3: y = (0.3 − 0.5) · 2.
    expect(focus.target[0]).toBeCloseTo(-0.16, 1);
    expect(focus.target[1]).toBeCloseTo(-0.4, 1);
    expect(focus.radius).toBeLessThan(0.3);
  });

  it('of two such spots takes the side of the larger one', () => {
    const big = disc(0.21, 0.3, 0.05);
    const small = disc(0.79, 0.7, 0.02);
    const focus = computeAreaFocus({
      meshes,
      mask: maskOf((u, v) => big(u, v) || small(u, v), 256),
      sampling: SAMPLING,
      view: VIEW,
    })!;

    expect(focus.parts).toBe(2);
    expect(focus.normal[2]).toBeCloseTo(1, 5);
  });
});
