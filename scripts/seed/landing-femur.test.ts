// The schematic femur of the landing page (#853), checked on the files it ships: every area exists, is one piece of a
// sensible size and carries its label, medial and lateral are those of a right bone, and the same code gives the files.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { CHAPTER_TERMS, QUIZ } from '../../apps/shell/src/landing/anatomy.ts';
import { AREAS, buildFemur, shaftAt, type Vec3 } from './landing-femur.ts';

const root = path.resolve(import.meta.dirname, '../..');
const file = (name: string) => readFileSync(path.join(root, 'apps/shell/public/landing/stage', name));
const manifest = JSON.parse(readFileSync(path.join(root, 'apps/shell/src/landing/femur.json'), 'utf8')) as {
  areas: { name: string; color: string; spots: [Vec3, Vec3][] }[];
};

/** The model file as written: positions, texture coordinates and triangles. */
function readGlb(bytes: Buffer) {
  const length = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + length).toString()) as {
    accessors: { count: number }[];
    bufferViews: { byteOffset: number }[];
  };
  const data = bytes.subarray(28 + length);
  const [p, , t, i] = json.bufferViews.map((view) => view.byteOffset) as [number, number, number, number];
  const count = json.accessors[0]!.count;
  return {
    positions: Array.from({ length: count }, (_, v) => [0, 4, 8].map((o) => data.readFloatLE(p + v * 12 + o)) as Vec3),
    uvs: Array.from({ length: count }, (_, v) => [0, 2].map((o) => data.readUInt16LE(t + v * 4 + o) / 65535)),
    triangles: Array.from(
      { length: json.accessors[3]!.count / 3 },
      (_, n) => [0, 2, 4].map((o) => data.readUInt16LE(i + n * 6 + o)) as [number, number, number],
    ),
  };
}

/** The colour of each texel of a palette PNG filtered against the row above, as the script writes it. */
function readPng(bytes: Buffer) {
  const chunks = new Map<string, Buffer>();
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at))
    chunks.set(bytes.toString('ascii', at + 4, at + 8), bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  const width = chunks.get('IHDR')!.readUInt32BE(0);
  const rows = inflateSync(chunks.get('IDAT')!);
  const pixels = new Uint8Array(width * width);
  for (let y = 0; y < width; y++)
    for (let x = 0; x < width; x++)
      pixels[y * width + x] = (rows[y * (width + 1) + 1 + x]! + (y ? pixels[(y - 1) * width + x]! : 0)) & 255;
  const palette = chunks.get('PLTE')!;
  return (u: number, v: number) => {
    const i = pixels[Math.min(width - 1, Math.floor(v * width)) * width + Math.min(width - 1, Math.floor(u * width))]!;
    return `#${palette.subarray(i * 3, i * 3 + 3).toString('hex')}`;
  };
}

describe('the schematic femur of the landing page', () => {
  const model = readGlb(file('femur.glb'));
  const colourAt = readPng(file('femur-areas.png'));
  const key = (v: number) => model.positions[v]!.join();
  /** By area name: its triangles, as the areas texture colours them. */
  const triangles = new Map<string, number[]>(AREAS.map(([name]) => [name, []]));
  const areaOf: string[] = [];
  model.triangles.forEach((t, n) => {
    const mean = (axis: number) => t.reduce((sum, v) => sum + model.uvs[v]![axis]!, 0) / 3;
    const colour = colourAt(mean(0), mean(1));
    const name = AREAS.find(([, c]) => c === colour)?.[0] ?? '';
    areaOf[n] = name;
    triangles.get(name)?.push(n);
  });
  const size = (n: number) => {
    const [a, b, c] = model.triangles[n]!.map((v) => model.positions[v]!) as [Vec3, Vec3, Vec3];
    const u = [0, 1, 2].map((i) => b[i]! - a[i]!);
    const v = [0, 1, 2].map((i) => c[i]! - a[i]!);
    return Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
  };
  const centre = (name: string): Vec3 => {
    const points = triangles.get(name)!.flatMap((n) => model.triangles[n]!.map((v) => model.positions[v]!));
    return [0, 1, 2].map((i) => points.reduce((sum, p) => sum + p[i]!, 0) / points.length) as Vec3;
  };

  it('has every structure the chapter and the quiz name, and the shaft, in colours the viewer tells apart', () => {
    expect(manifest.areas.map((a) => a.name)).toEqual(AREAS.map(([name]) => name));
    const named = [
      ...CHAPTER_TERMS.flatMap((terms) => Object.values<string>(terms)),
      ...QUIZ.flatMap((q) => q.options),
    ];
    expect(manifest.areas.map((a) => a.name)).toEqual(expect.arrayContaining([...named, 'corpus femoris']));
    const rgb = AREAS.map(([, c]) => [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16)));
    rgb.forEach((a, i) =>
      rgb.slice(i + 1).forEach((b) => expect(Math.max(...a.map((c, k) => Math.abs(c - b[k]!)))).toBeGreaterThan(20)),
    );
    expect(areaOf.filter((name) => !name)).toEqual([]);
  });

  it('gives each area a sensible size', () => {
    const total = model.triangles.reduce((sum, _, n) => sum + size(n), 0);
    for (const [name, list] of triangles) {
      const share = list.reduce((sum, n) => sum + size(n), 0) / total;
      expect(share, name).toBeGreaterThan(0.003);
      expect(share, name).toBeLessThan(name === 'corpus femoris' ? 0.45 : 0.12);
    }
  });

  it('keeps each area in one piece', () => {
    const at = new Map<string, number[]>();
    model.triangles.forEach((t, n) => t.forEach((v) => at.set(key(v), [...(at.get(key(v)) ?? []), n])));
    for (const [name, list] of triangles) {
      const seen = new Set<number>();
      let largest = 0;
      for (const start of list) {
        if (seen.has(start)) continue;
        const piece = [start];
        seen.add(start);
        for (let i = 0; i < piece.length; i++)
          for (const v of model.triangles[piece[i]!]!)
            for (const next of at.get(key(v))!)
              if (!seen.has(next) && areaOf[next] === name) {
                seen.add(next);
                piece.push(next);
              }
        largest = Math.max(largest, piece.length);
      }
      // Single triangles where three areas meet may stand apart at the texture's resolution.
      expect(largest / list.length, name).toBeGreaterThan(0.97);
    }
  });

  it('puts every place of a label on its own area', () => {
    for (const { name, spots } of manifest.areas) {
      expect(spots.length, name).toBeGreaterThan(0);
      for (const [point] of spots) {
        const around = areaOf.filter((_, n) =>
          model.triangles[n]!.some((v) => Math.hypot(...model.positions[v]!.map((c, i) => c - point[i]!)) < 0.002),
        );
        expect(around.length, name).toBeGreaterThan(0);
        expect(around.filter((a) => a === name).length / around.length, name).toBeGreaterThan(0.5);
      }
    }
  });

  it('is a right femur: seen from the front, the head and the medial side point to +x', () => {
    const x = (name: string) => centre(name)[0];
    const z = (name: string) => centre(name)[2];
    expect(x('caput femoris')).toBeGreaterThan(x('trochanter major') + 3);
    expect(x('trochanter minor')).toBeGreaterThan(x('trochanter major'));
    expect(x('condylus medialis')).toBeGreaterThan(x('condylus lateralis'));
    expect(x('epicondylus medialis')).toBeGreaterThan(x('epicondylus lateralis'));
    expect(x('labium mediale lineae asperae')).toBeGreaterThan(x('labium laterale lineae asperae'));
    expect(x('linea supracondylaris medialis')).toBeGreaterThan(x('linea supracondylaris lateralis'));
    // Front and back.
    expect(z('linea intertrochanterica')).toBeGreaterThan(z('crista intertrochanterica'));
    expect(z('trochanter minor')).toBeLessThan(z('corpus femoris'));
    expect(z('facies patellaris')).toBeGreaterThan(z('facies poplitea') + 1);
    // The shaft leans towards the midline, so with it held upright the medial condyle reaches lower.
    const axis = [shaftAt(33).x - shaftAt(14).x, 19];
    const lowest = (name: string) =>
      Math.min(
        ...triangles
          .get(name)!
          .flatMap((n) => model.triangles[n]!.map((v) => model.positions[v]!))
          .map((p) => (p[0] * axis[0]! + p[1] * axis[1]!) / Math.hypot(...axis)),
      );
    expect(lowest('condylus medialis')).toBeLessThan(lowest('condylus lateralis'));
  });

  describe('the script', () => {
    let built: ReturnType<typeof buildFemur>;
    beforeAll(() => {
      built = buildFemur();
    }, 60_000);

    it('writes the model and the places of the labels that are committed', () => {
      expect(built.model.equals(file('femur.glb'))).toBe(true);
      expect(built.areas).toEqual(manifest.areas);
    });
  });
});
