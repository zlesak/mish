import { describe, expect, it } from 'vitest';
import { computeAreaAnchors } from '../../src/scene/areaAnchors';
import { areaMaskFromPixels, computeAreaFocus } from '../../src/scene/areaFocus';
import type { MaskPixels } from '../../src/scene/areaIndex';
import type { Vec3 } from '../../src/scene/vec3';
import type { FocusMesh } from '../../src/scene/worldMesh';
import { cpuMsOf } from '../cpu';
import { dot, grid, len, SAMPLING, sphere, square, sub, unit, VIEW } from '../meshFixtures';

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
