import { readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { cpuMsOf } from '../cpu';
import { computeAreaAnchors } from '../../src/scene/areaAnchors';
import type { FocusMesh } from '../../src/scene/worldMesh';

// #286: the anchors of the callouts on the viewer's own fixture – the largest model there is (fixtures/sample_model.glb,
// a UV sphere, 1 024 triangles) with its areas mask (fixtures/sample_areas.png, three patches) – read from the files, no
// three, no worker: what the worker computes, and how long it takes.

const fixtures = path.join(import.meta.dirname, '../../fixtures');

/** Positions, UVs and indices of the fixture GLB's one mesh (accessors 0, 2 and 3 of scripts/make-fixture.mjs). */
function sphereFromGlb(): FocusMesh {
  const glb = readFileSync(path.join(fixtures, 'sample_model.glb'));
  const jsonLength = glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8')) as {
    accessors: { bufferView: number; count: number }[];
    bufferViews: { byteOffset: number; byteLength: number }[];
  };
  const binStart = 20 + jsonLength + 8;
  const view = (accessor: number) => {
    const { bufferView, count } = gltf.accessors[accessor]!;
    const { byteOffset } = gltf.bufferViews[bufferView]!;
    return { start: binStart + byteOffset, count };
  };
  const floats = (accessor: number, per: number) => {
    const { start, count } = view(accessor);
    return Float32Array.from({ length: count * per }, (_v, i) => glb.readFloatLE(start + i * 4));
  };
  const { start, count } = view(3);
  const index = Uint32Array.from({ length: count }, (_v, i) => glb.readUInt16LE(start + i * 2));
  return { name: 'sample', positions: floats(0, 3), uvs: floats(2, 2), index, matrix: null };
}

/** RGBA pixels of the fixture PNG (8-bit RGB, filter 0, one IDAT: what make-fixture.mjs writes). */
function areasMask() {
  const png = readFileSync(path.join(fixtures, 'sample_areas.png'));
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const idat = png.indexOf('IDAT');
  const length = png.readUInt32BE(idat - 4);
  const raw = inflateSync(png.subarray(idat + 4, idat + 4 + length));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = y * (width * 3 + 1) + 1 + x * 3;
      data.set([raw[at]!, raw[at + 1]!, raw[at + 2]!, 255], (y * width + x) * 4);
    }
  return { data, width, height };
}

const AREAS = [
  { key: 'left', color: { r: 0xd2, g: 0x2d, b: 0x40 } },
  { key: 'middle', color: { r: 0x2d, g: 0x6f, b: 0xd2 } },
  { key: 'right', color: { r: 0x2d, g: 0xa8, b: 0x4a } },
];
const SAMPLING = { flipY: false, wrapU: true, wrapV: true };
/** The default camera of the viewer (CameraActions.DEFAULT_CAMERA_POSITION) looks at the sphere from here. */
const CAMERA: [number, number, number] = [-1.8, 0.6, 2.7];

const cosine = (normal: readonly number[], from: readonly number[], to: readonly number[]) => {
  const d = [to[0]! - from[0]!, to[1]! - from[1]!, to[2]! - from[2]!];
  return (normal[0]! * d[0]! + normal[1]! * d[1]! + normal[2]! * d[2]!) / Math.hypot(d[0]!, d[1]!, d[2]!);
};

describe('#286 anchors on the fixture model', () => {
  it('each patch of the sphere gets an anchor on its surface that faces the default camera, within the time budget (< 1 s)', () => {
    const mesh = sphereFromGlb();
    const pixels = areasMask();
    expect(mesh.index!.length / 3).toBe(1024);
    const { value: anchors, cpuMs } = cpuMsOf(() =>
      computeAreaAnchors({ meshes: [mesh], pixels, sampling: SAMPLING, areas: AREAS }),
    );
    expect(anchors.map((a) => a.key)).toEqual(['left', 'middle', 'right']);
    for (const a of anchors) {
      // On the unit sphere (chords of the tessellation lie a little inside), the normal points away from the centre
      // and the patch looks at the default camera: its label needs no turning of the model.
      expect(Math.hypot(...a.point)).toBeGreaterThan(0.9);
      expect(Math.hypot(...a.point)).toBeLessThanOrEqual(1.0001);
      expect(cosine(a.surfaceNormal, a.point, CAMERA)).toBeGreaterThan(0.1);
    }
    // CPU time, not wall-clock (#497): the wait for a core on a loaded runner does not count.
    expect(cpuMs).toBeLessThan(1000);
  });

  it('an equator band (a ring): the surface normal at its anchor is horizontal and outward, not the cancelled mean normal', () => {
    const size = 64;
    const data = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const band = Math.abs((y + 0.5) / size - 0.5) < 0.07;
        data.set(band ? [0x2d, 0x6f, 0xd2, 255] : [0, 0, 0, 0], (y * size + x) * 4);
      }
    const [ring] = computeAreaAnchors({
      meshes: [sphereFromGlb()],
      pixels: { data, width: size, height: size },
      sampling: SAMPLING,
      areas: [AREAS[1]!],
    });
    const radial = ring!.point.map((c) => c / Math.hypot(...ring!.point));
    expect(Math.abs(ring!.surfaceNormal[1])).toBeLessThan(0.3);
    expect(
      ring!.surfaceNormal[0] * radial[0]! + ring!.surfaceNormal[1] * radial[1]! + ring!.surfaceNormal[2] * radial[2]!,
    ).toBeGreaterThan(0.95);
  });

  it('a ring (the equator band) can be labelled from every side: some place of the area faces any camera direction', () => {
    const size = 64;
    const data = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const band = Math.abs((y + 0.5) / size - 0.5) < 0.07;
        data.set(band ? [0x2d, 0x6f, 0xd2, 255] : [0, 0, 0, 0], (y * size + x) * 4);
      }
    const [ring] = computeAreaAnchors({
      meshes: [sphereFromGlb()],
      pixels: { data, width: size, height: size },
      sampling: SAMPLING,
      areas: [AREAS[1]!],
    });
    const places = [ring!, ...ring!.alternatives!];
    expect(ring!.alternatives!.length).toBeGreaterThanOrEqual(4);
    // The one main anchor faces only some of the directions (it is a single point on the ring); with the others, all.
    for (const angle of [0, 90, 180, 270].map((d) => (d * Math.PI) / 180)) {
      const camera: [number, number, number] = [3 * Math.cos(angle), 0.4, 3 * Math.sin(angle)];
      const best = Math.max(...places.map((p) => cosine(p.surfaceNormal, p.point, camera)));
      expect(best, `camera at ${Math.round((angle * 180) / Math.PI)} degrees`).toBeGreaterThan(0.5);
    }
  });
});
