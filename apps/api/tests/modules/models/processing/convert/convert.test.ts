import fs from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import jpeg from 'jpeg-js';
import { MeshoptDecoder } from 'meshoptimizer';
import { describe, expect, it, vi } from 'vitest';
import { parseAreasCsv } from '@mish/model-files';
import { ciMs, threadCpuMs } from '@mish/service-kit/testing';
import {
  InvalidModelError,
  MemoryBudget,
  MemoryBudgetError,
  ObjGeometryBuilder,
} from '../../../../../src/modules/models/processing/convert/obj-geometry';
import {
  ConversionRunner,
  workerFile,
  type RunResult,
} from '../../../../../src/modules/models/processing/convert/runner';
import type { SourceKind } from '../../../../../src/modules/models/processing/convert/session';

// The CONVERT step's converter without Mongo or Nest (M2-12, ADR 0005 R28/R29): the OBJ reader, the GLB it writes
// (Meshopt, same triangles, same texture coordinates, so the same areas), and the worker runner's limits (timeout,
// heap, memory budget, abort, concurrency 1). The step inside model-processing, the event loop during a 150 MB
// conversion and the access rules of the converted file: convert-processing.test.ts.

vi.setConfig({ testTimeout: 60_000 });

const LIMITS = { timeoutMs: 60_000, maxHeapMb: 256, maxMemoryMb: 512 };
const never = new AbortController().signal;

async function* chunks(data: Buffer | string, size = 64 * 1024): AsyncGenerator<Uint8Array> {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size);
}

const convert = (data: Buffer | string, kind: SourceKind = 'obj', runner = new ConversionRunner(LIMITS)) =>
  runner.run(chunks(data), { kind, name: 'test', signal: never });

/** A GLB over the memory budget: refused before allocating as RESOURCE_LIMIT (OBJ), or served as uploaded (GLB, NIT-7). */
const budgetRefused = (r: RunResult): boolean =>
  (r.kind === 'failed' && r.reason === 'RESOURCE_LIMIT') ||
  (r.kind === 'unchanged' && /memory budget/.test(String((r as { reason?: string }).reason)));

function converted(result: RunResult): Uint8Array {
  if (result.kind !== 'converted') throw new Error(`not converted: ${JSON.stringify(result)}`);
  return result.glb;
}

/** extensionsUsed / extensionsRequired straight from the GLB's JSON chunk. */
function glbJson(glb: Uint8Array): { extensionsUsed?: string[]; extensionsRequired?: string[]; images?: unknown[] } {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  expect(view.getUint32(0, true)).toBe(0x46546c67); // 'glTF'
  const length = view.getUint32(12, true);
  return JSON.parse(Buffer.from(glb.buffer, glb.byteOffset + 20, length).toString('utf8'));
}

/** Decodes a GLB like the viewer does (Meshopt decoder): the first primitive's texture coordinates and triangles. */
async function readGlb(glb: Uint8Array) {
  await MeshoptDecoder.ready;
  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const doc = await io.readBinary(glb);
  const node = doc.getRoot().listNodes()[0]!;
  const primitive = doc.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
  const position = primitive.getAttribute('POSITION')!;
  return {
    doc,
    uvs: primitive.getAttribute('TEXCOORD_0')?.getArray() ?? null,
    indices: primitive.getIndices()!.getArray()!,
    vertexCount: position.getCount(),
    /** World-space bounding box: dequantised positions × node scale + translation. */
    bounds: (() => {
      const s = node.getScale()[0];
      const t = node.getTranslation();
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      const el: number[] = [];
      for (let i = 0; i < position.getCount(); i++) {
        position.getElement(i, el);
        for (let a = 0; a < 3; a++) {
          const v = el[a]! * s + t[a]!;
          min[a] = Math.min(min[a]!, v);
          max[a] = Math.max(max[a]!, v);
        }
      }
      return { min, max };
    })(),
    hasNormals: primitive.getAttribute('NORMAL') !== null,
    hasColors: primitive.getAttribute('COLOR_0') !== null,
  };
}

/**
 * The reference reading of an OBJ, independent of ObjGeometryBuilder and as three's OBJLoader does it: every face
 * fanned into triangles, each corner with its own texture coordinate.
 */
function objTriangles(text: string) {
  const vt: number[][] = [];
  const v: number[][] = [];
  const tris: number[][][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const p = raw.trim().split(/\s+/);
    if (p[0] === 'v') v.push(p.slice(1, 4).map(Number));
    if (p[0] === 'vt') vt.push([Number(p[1]), Number(p[2] ?? 0)]);
    if (p[0] === 'f') {
      const corners = p.slice(1).map((c) => {
        const [, t] = c.split('/');
        return vt[Number(t) > 0 ? Number(t) - 1 : vt.length + Number(t)]!;
      });
      for (let i = 1; i + 1 < corners.length; i++) tris.push([corners[0]!, corners[i]!, corners[i + 1]!]);
    }
  }
  const min = [0, 1, 2].map((a) => Math.min(...v.map((x) => x[a]!)));
  const max = [0, 1, 2].map((a) => Math.max(...v.map((x) => x[a]!)));
  return { tris, bounds: { min, max } };
}

function glbTriangles(uvs: ArrayLike<number>, indices: ArrayLike<number>): number[][][] {
  const tris: number[][][] = [];
  for (let i = 0; i < indices.length; i += 3)
    tris.push([0, 1, 2].map((k) => [uvs[indices[i + k]! * 2]!, uvs[indices[i + k]! * 2 + 1]!]));
  return tris;
}

/** The OBJ's triangles as the converted GLB writes them: v counted from the top of the picture, in float32. */
const turned = (tris: number[][][]) => tris.map((t) => t.map(([u, v]) => [u!, 1 - Math.fround(v!)]));

/** A triangle as a key independent of corner order: its float32 texture coordinates, sorted. */
const triKey = (t: number[][]) =>
  t
    .map(([u, v]) => `${Math.fround(u!)},${Math.fround(v!)}`)
    .sort()
    .join(' ');

interface Texture {
  width: number;
  height: number;
  data: Uint8Array;
}

/**
 * The rule by which the viewer reads a picture (#677): an OBJ counts v from its bottom edge, a GLB (the converted one
 * too) from its top.
 */
type Rule = 'obj' | 'gltf';

/** The texture pixel under a texture coordinate, like the viewer's EventManager. */
function sample(tex: Texture, [u, v]: number[], rule: Rule): [number, number, number] {
  const x = Math.max(0, Math.min(tex.width - 1, Math.floor(u! * tex.width)));
  const y = Math.max(0, Math.min(tex.height - 1, Math.floor((rule === 'obj' ? 1 - v! : v!) * tex.height)));
  const o = (y * tex.width + x) * 4;
  return [tex.data[o]!, tex.data[o + 1]!, tex.data[o + 2]!];
}

/** How far (in pixels) the centre of a converted triangle lands in the picture from that of its OBJ triangle. */
function largestShift(obj: number[][][], glb: number[][][], tex: Texture): number {
  const centre = (t: number[][], k: number) => (t[0]![k]! + t[1]![k]! + t[2]![k]!) / 3;
  const written = new Map(glb.map((t) => [triKey(t), t]));
  return obj.reduce((largest, t, i) => {
    const after = written.get(triKey(turned([t])[0]!))!;
    if (!after) throw new Error(`triangle ${i} is missing`);
    const du = Math.abs(centre(t, 0) - centre(after, 0)) * tex.width;
    const dv = Math.abs(1 - centre(t, 1) - centre(after, 1)) * tex.height;
    return Math.max(largest, du, dv);
  }, 0);
}

/** Areas of a texture found on a mesh: the CSV colours some triangle's centre lies on (JPEG noise tolerated). */
function areasOnMesh(tris: number[][][], tex: Texture, csv: string, rule: Rule) {
  const areas = parseAreasCsv(csv).areas.map((a) => ({
    ...a,
    rgb: [1, 3, 5].map((i) => parseInt(a.color.slice(i, i + 2), 16)),
  }));
  const pixels: string[] = [];
  const found = new Set<string>();
  for (const t of tris) {
    const centre = [(t[0]![0]! + t[1]![0]! + t[2]![0]!) / 3, (t[0]![1]! + t[1]![1]! + t[2]![1]!) / 3];
    const px = sample(tex, centre, rule);
    pixels.push(px.join(','));
    const near = areas.find((a) => Math.hypot(a.rgb[0]! - px[0], a.rgb[1]! - px[1], a.rgb[2]! - px[2]) <= 30);
    if (near) found.add(`${near.color.toLowerCase()} ${near.name}`);
  }
  return { pixels: pixels.sort(), areas: [...found].sort() };
}

// ------------------------------------------------------------------------------------------------- synthetic model

/** A grid of `n` × `n` quads over the unit square, with texture coordinates, normals and (optionally) colours. */
function gridObj(n: number, { colors = false, normals = true } = {}): string {
  const lines = ['# grid', 'mtllib grid.mtl', 'o grid', 'usemtl grid'];
  for (let y = 0; y <= n; y++)
    for (let x = 0; x <= n; x++)
      lines.push(`v ${x / n} ${y / n} ${((x * y) % 7) / 70}${colors ? ` ${x / n} ${y / n} 0.5` : ''}`);
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) lines.push(`vt ${x / n} ${y / n}`);
  if (normals) lines.push('vn 0 0 1');
  const id = (x: number, y: number) => y * (n + 1) + x + 1;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const c = [id(x, y), id(x + 1, y), id(x + 1, y + 1), id(x, y + 1)];
      lines.push(`f ${c.map((i) => (normals ? `${i}/${i}/1` : `${i}/${i}`)).join(' ')}`);
    }
  return `${lines.join('\n')}\n`;
}

/** A 64 × 64 JPEG with four coloured quadrants (the area mask of the synthetic model) and its CSV. */
function quadrantTexture() {
  const width = 64;
  const height = 64;
  const colors = [
    [255, 0, 0],
    [0, 200, 0],
    [0, 0, 255],
    [255, 220, 0],
  ];
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const c = colors[(y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1)]!;
      data.set([...c, 255], (y * width + x) * 4);
    }
  const file = jpeg.encode({ width, height, data }, 95).data;
  const csv = '#ff0000;Lalok\n#00c800;Krk\n#0000ff;Spodina\n#ffdc00;Hrot\n#123456;Nikde\n';
  return { file, csv };
}

const decodeJpeg = (file: Buffer): Texture => jpeg.decode(file, { useTArray: true, formatAsRGBA: true });

// ------------------------------------------------------------------------------------------------------ OBJ reader

describe('ObjGeometryBuilder (OBJ → indexed triangles)', () => {
  const build = (text: string, split?: number) => {
    const b = new ObjGeometryBuilder(new MemoryBudget(64 * 1024 * 1024));
    if (split === undefined) b.feed(text);
    else for (let i = 0; i < text.length; i += split) b.feed(text.slice(i, i + split));
    return b.finish();
  };

  it('fans polygons like OBJLoader, shares identical corners, keeps texture coordinates as written', () => {
    const g = build('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0.25 0.75\nvt 1 0\nvt 1 1\nvt 0 1\nf 1/1 2/2 3/3 4/4\n');
    expect(g.triangleCount).toBe(2);
    expect([...g.indices]).toEqual([0, 1, 2, 0, 2, 3]);
    expect(g.vertexCount).toBe(4);
    expect([...g.uvs!.subarray(0, 2)]).toEqual([0.25, 0.75]); // as written; the GLB writer turns v (#677)
    expect(g.normals).toBeNull();
    expect(g.colors).toBeNull();
  });

  it('the same geometry whatever the chunk boundaries (CRLF split between chunks, a line across chunks)', () => {
    const text = gridObj(6).replace(/\n/g, '\r\n');
    const whole = build(text);
    for (const split of [1, 7, 4096]) {
      const parts = build(text, split);
      expect([...parts.indices]).toEqual([...whole.indices]);
      expect([...parts.positions]).toEqual([...whole.positions]);
      expect([...parts.uvs!]).toEqual([...whole.uvs!]);
    }
  });

  it('a position with two texture coordinates (a UV seam) becomes two vertices; v//vn and negative indices', () => {
    const g = build(
      'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nvt 0.5 0.5\nvn 0 0 1\nf -3/1/1 -2/2/1 -1/3/1\nf 1/4/1 2/2/1 3/3/1\n',
    );
    expect(g.vertexCount).toBe(4);
    expect(g.normals).not.toBeNull();
    const n = build('v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 0 0 1\nf 1//1 2//1 3//1\n');
    expect(n.uvs).toBeNull();
    expect([...n.normals!]).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  });

  it('vertex colours (v x y z r g b, Metashape) are kept; normals only when every corner has one', () => {
    const g = build(gridObj(2, { colors: true }));
    expect(g.colors).not.toBeNull();
    const mixed = build('v 0 0 0\nv 1 0 0\nv 0 1 0\nvn 0 0 1\nf 1//1 2//1 3//1\nf 1 2 3\n');
    expect(mixed.normals).toBeNull();
  });

  it.each([
    ['no faces', 'v 0 0 0\nv 1 0 0\n'],
    ['an index out of range', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 4\n'],
    ['a texture index out of range', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/2 3/1\n'],
    ['a face with two corners', 'v 0 0 0\nv 1 0 0\nf 1 2\n'],
    ['a coordinate that is not a number', 'v 0 0 zero\n'],
  ])('refuses %s (InvalidModelError → INVALID_FILE)', (_, text) => {
    expect(() => build(text)).toThrow(InvalidModelError);
  });

  it('refuses a line longer than 64 KiB before buffering more of it (no newline = no OBJ)', () => {
    const b = new ObjGeometryBuilder(new MemoryBudget(64 * 1024 * 1024));
    expect(() => b.feed(`v ${'1'.repeat(70 * 1024)}`)).toThrow(/too long/);
  });

  it('the typed arrays count against the memory budget (resourceLimits caps only the V8 heap)', () => {
    const b = new ObjGeometryBuilder(new MemoryBudget(256 * 1024));
    expect(() => b.feed(gridObj(80))).toThrow(MemoryBudgetError);
  });
});

// --------------------------------------------------------------------------------------------- GLB and same areas

describe('OBJ → GLB with Meshopt in a worker thread (R28)', () => {
  it('the worker file exists next to the runner (TypeScript under Vitest, worker.js in dist)', () => {
    expect(fs.existsSync(workerFile())).toBe(true);
  });

  it('writes EXT_meshopt_compression (a name the viewer decodes, M2-6) with quantised geometry', async () => {
    const glb = converted(await convert(gridObj(10)));
    const json = glbJson(glb);
    expect(json.extensionsRequired).toEqual(
      expect.arrayContaining(['EXT_meshopt_compression', 'KHR_mesh_quantization']),
    );
    // No Draco, no texture extension: textures stay the uploaded JPG/PNG files (R28).
    expect(json.extensionsUsed!.every((e) => ['EXT_meshopt_compression', 'KHR_mesh_quantization'].includes(e))).toBe(
      true,
    );
    expect(json.images ?? []).toEqual([]);
  });

  it('writes texture coordinates by the rule of glTF: what lies at the top of the OBJ’s picture stays there (#677)', async () => {
    const obj = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0.25 0.75\nf 1/1 2/2 3/3\n';
    const after = await readGlb(converted(await convert(obj)));
    expect(glbTriangles(after.uvs!, after.indices).map(triKey)).toEqual([
      triKey([
        [0, 1],
        [1, 1],
        [0.25, 0.25],
      ]),
    ]);
  });

  it('synthetic model: same triangles, same texture coordinates, same areas and colours before and after', async () => {
    const obj = gridObj(24, { colors: true });
    const { file, csv } = quadrantTexture();
    const tex = decodeJpeg(file);
    const before = objTriangles(obj);
    const after = await readGlb(converted(await convert(obj)));
    const afterTris = glbTriangles(after.uvs!, after.indices);
    expect(afterTris.length).toBe(before.tris.length);
    expect(afterTris.map(triKey).sort()).toEqual(turned(before.tris).map(triKey).sort());
    const a = areasOnMesh(before.tris, tex, csv, 'obj');
    const b = areasOnMesh(afterTris, tex, csv, 'gltf');
    expect(b.pixels).toEqual(a.pixels);
    expect(b.areas).toEqual(a.areas);
    expect(b.areas).toEqual(['#0000ff Spodina', '#00c800 Krk', '#ff0000 Lalok', '#ffdc00 Hrot']);
    expect(after.hasColors).toBe(true);
    for (let k = 0; k < 3; k++) {
      expect(after.bounds.min[k]).toBeCloseTo(before.bounds.min[k]!, 3);
      expect(after.bounds.max[k]).toBeCloseTo(before.bounds.max[k]!, 3);
    }
  });

  it('a GLB on input is only re-coded with Meshopt; one that already uses Meshopt stays unchanged', async () => {
    const glb = Buffer.from(converted(await convert(gridObj(10))));
    expect((await convert(glb, 'glb')).kind).toBe('unchanged');
  });

  it.each([
    ['an OBJ without faces', 'v 0 0 0\n', 'obj'],
    ['binary data named OBJ', Buffer.from([0x76, 0x20, 0x00, 0x01, 0x02]), 'obj'],
    ['a damaged GLB', Buffer.concat([Buffer.from('glTF'), Buffer.alloc(60)]), 'glb'],
  ] as const)('%s → INVALID_FILE (the model keeps its original)', async (_, data, kind) => {
    const result = await convert(data, kind);
    expect(result.kind === 'failed' && result.reason).toBe('INVALID_FILE');
  });
});

// Real files of the old system (#107: not copied into this repo; the prototype used them). The default path is the old
// repo next to the worktrees; set MISH_REAL_MODELS_DIR to its src/test/resources elsewhere.
const realDir =
  process.env['MISH_REAL_MODELS_DIR'] ??
  path.resolve(__dirname, '../../../../../../../../../mishappfrontend/src/test/resources');
const real = (f: string) => path.join(realDir, f);
const hasReal = fs.existsSync(real('advanced_model/femur.obj'));

describe.skipIf(!hasReal)('reference model of the old system (femur: OBJ + JPG + CSV, glb)', () => {
  it('femur.obj → GLB: same triangles, and the same areas and colours of both area textures', async () => {
    const obj = fs.readFileSync(real('advanced_model/femur.obj'), 'utf8');
    const started = Date.now();
    const glb = converted(await convert(obj));
    const ms = Date.now() - started;
    const before = objTriangles(obj);
    const after = await readGlb(glb);
    const afterTris = glbTriangles(after.uvs!, after.indices);
    expect(afterTris.length).toBe(100_000);
    expect(afterTris.map(triKey).sort()).toEqual(turned(before.tris).map(triKey).sort());
    expect(after.hasNormals && after.hasColors).toBe(true);
    for (let k = 0; k < 3; k++) {
      expect(after.bounds.min[k]).toBeCloseTo(before.bounds.min[k]!, 3);
      expect(after.bounds.max[k]).toBeCloseTo(before.bounds.max[k]!, 3);
    }
    const found: Record<string, string[]> = {};
    for (const part of ['parts1', 'parts2']) {
      const tex = decodeJpeg(fs.readFileSync(real(`advanced_model/femur.1001-${part}.jpg`)));
      const csv = fs.readFileSync(real(`advanced_model/femur.1001-${part}.csv`), 'utf8');
      const a = areasOnMesh(before.tris, tex, csv, 'obj');
      const b = areasOnMesh(afterTris, tex, csv, 'gltf');
      // 1 − v in float32 is not exact: a centre lying on a pixel edge may fall on the other side of it.
      expect(largestShift(before.tris, afterTris, tex)).toBeLessThan(0.001);
      expect(b.areas).toEqual(a.areas);
      expect(b.areas.length).toBeGreaterThan(0);
      found[part] = b.areas;
    }
    const report = process.env['MISH_CONVERSION_REPORT'];
    if (report !== undefined)
      fs.appendFileSync(
        report,
        `${JSON.stringify({ file: 'femur.obj', before: Buffer.byteLength(obj), after: glb.byteLength, ms, areas: found })}\n`,
      );
  });

  it('simple_model.glb is re-coded smaller; its embedded texture stays byte for byte', async () => {
    const source = fs.readFileSync(real('simple_model.glb'));
    const result = await convert(source, 'glb');
    const glb = converted(result);
    expect(glb.byteLength).toBeLessThan(source.byteLength);
    expect(glbJson(glb).extensionsUsed).toContain('EXT_meshopt_compression');
    const image = async (bytes: Uint8Array) =>
      Buffer.from((await readGlb(bytes)).doc.getRoot().listTextures()[0]!.getImage()!).toString('base64');
    expect(await image(glb)).toBe(await image(source));
    const report = process.env['MISH_CONVERSION_REPORT'];
    if (report !== undefined)
      fs.appendFileSync(
        report,
        `${JSON.stringify({ file: 'simple_model.glb', before: source.length, after: glb.byteLength })}\n`,
      );
  });
});

// ---------------------------------------------------------------------------------------------------- the runner

/** A GLB whose JSON chunk alone needs far more heap than 16 MB to parse (many nodes). */
function heapHeavyGlb(): Buffer {
  const nodes = Array.from({ length: 400_000 }, (_, i) => ({ name: `n${i}`, translation: [i, i, i] }));
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [0] }], scene: 0, nodes }));
  const padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + padded.length, 8);
  header.writeUInt32LE(padded.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, padded]);
}

describe('NIT-7: a GLB whose re-code plan exceeds the memory budget is served as uploaded, no warning', () => {
  it('RESOURCE_LIMIT-NIT-7: an 8 MB incompressible GLB over a small budget → unchanged, not failed', async () => {
    const runner = new ConversionRunner({ ...LIMITS, maxMemoryMb: 64 });
    expect((await convert(padGlb(8), 'glb', runner)).kind).toBe('unchanged');
  });

  it('RESOURCE_LIMIT-NIT-7: an OBJ over the budget still fails (nothing to show without conversion)', async () => {
    const runner = new ConversionRunner({ ...LIMITS, maxMemoryMb: 1 });
    expect(await convert(gridObj(120), 'obj', runner)).toMatchObject({ kind: 'failed', reason: 'RESOURCE_LIMIT' });
  });
});

describe('ConversionRunner limits (R29: timeout, resourceLimits, memory budget, abort, concurrency 1)', () => {
  it('over the timeout → TIMEOUT, the worker is terminated (here: a source that never ends)', async () => {
    const runner = new ConversionRunner({ ...LIMITS, timeoutMs: 300 });
    async function* stalled(): AsyncGenerator<Uint8Array> {
      yield Buffer.from('v 0 0 0\n');
      await new Promise(() => undefined);
    }
    const result = await runner.run(stalled(), { kind: 'obj', name: 't', signal: never });
    expect(result).toMatchObject({ kind: 'failed', reason: 'TIMEOUT' });
    expect(runner.active).toBe(0);
  });

  it('over the worker heap (resourceLimits) → RESOURCE_LIMIT, and the app process lives on', async () => {
    const runner = new ConversionRunner({ ...LIMITS, maxHeapMb: 16 });
    const result = await convert(heapHeavyGlb(), 'glb', runner);
    expect(result).toMatchObject({ kind: 'failed', reason: 'RESOURCE_LIMIT' });
    // The next conversion runs normally.
    expect((await convert(gridObj(4), 'obj', runner)).kind).toBe('converted');
  });

  it('over the memory budget (typed arrays) → RESOURCE_LIMIT', async () => {
    const runner = new ConversionRunner({ ...LIMITS, maxMemoryMb: 1 });
    expect(await convert(gridObj(120), 'obj', runner)).toMatchObject({ kind: 'failed', reason: 'RESOURCE_LIMIT' });
  });

  it("the operation's abort terminates the worker and rejects with the abort reason (the queue retries)", async () => {
    const runner = new ConversionRunner(LIMITS);
    const controller = new AbortController();
    async function* slow(): AsyncGenerator<Uint8Array> {
      yield Buffer.from('v 0 0 0\n');
      controller.abort(new Error('lease lost'));
      await new Promise(() => undefined);
    }
    await expect(runner.run(slow(), { kind: 'obj', name: 't', signal: controller.signal })).rejects.toThrow(
      'lease lost',
    );
    expect(runner.active).toBe(0);
  });

  it('one conversion at a time per process: a second waits for the first', async () => {
    const runner = new ConversionRunner(LIMITS);
    let maxActive = 0;
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((r) => (releaseFirst = r));
    async function* held(name: string, gate?: Promise<void>): AsyncGenerator<Uint8Array> {
      order.push(`${name} start`);
      maxActive = Math.max(maxActive, runner.active);
      if (gate) await gate;
      yield Buffer.from(gridObj(3));
      order.push(`${name} fed`);
    }
    const first = runner.run(held('a', firstHeld), { kind: 'obj', name: 'a', signal: never });
    const second = runner.run(held('b'), { kind: 'obj', name: 'b', signal: never });
    await vi.waitFor(() => expect(order).toContain('a start'));
    expect(order).not.toContain('b start');
    releaseFirst();
    const [ra, rb] = await Promise.all([first, second]);
    expect([ra.kind, rb.kind]).toEqual(['converted', 'converted']);
    expect(order).toEqual(['a start', 'a fed', 'b start', 'b fed']);
    expect(maxActive).toBe(1);
  });
});

// ------------------------------------------------------------------------------- hostile files (DEVCR-M2-12 round 1)

/** A GLB from a JSON object and an optional BIN chunk (the reviewer's generator, wt/.devcr-m2/m2-12-hostile). */
function glbOf(json: unknown, bin?: Buffer): Buffer {
  let j = Buffer.from(JSON.stringify(json));
  j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
  const parts = [Buffer.alloc(12), Buffer.alloc(8), j];
  if (bin) {
    const b = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
    const h = Buffer.alloc(8);
    h.writeUInt32LE(b.length, 0);
    h.writeUInt32LE(0x004e4942, 4);
    parts.push(h, b);
  }
  parts[1]!.writeUInt32LE(j.length, 0);
  parts[1]!.writeUInt32LE(0x4e4f534a, 4);
  const total = parts.reduce((a, b) => a + b.length, 0);
  parts[0]!.writeUInt32LE(0x46546c67, 0);
  parts[0]!.writeUInt32LE(2, 4);
  parts[0]!.writeUInt32LE(total, 8);
  return Buffer.concat(parts);
}
const TRI = (() => {
  const b = Buffer.alloc(36);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => b.writeFloatLE(v, i * 4));
  return b;
})();
type Json = Record<string, unknown> & { accessors: Record<string, unknown>[]; bufferViews: Record<string, unknown>[] };
const baseGltf = (extra: Record<string, unknown> = {}): Json => ({
  asset: { version: '2.0' },
  buffers: [{ byteLength: 36 }],
  bufferViews: [{ buffer: 0, byteLength: 36 }],
  accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  nodes: [{ mesh: 0 }],
  scenes: [{ nodes: [0] }],
  scene: 0,
  ...extra,
});
const withAccessor = (accessor: Record<string, unknown>) => {
  const json = baseGltf();
  json.accessors.push(accessor);
  return glbOf(json, TRI);
};

/** sparse-commit-2g.glb: 10.5 MB; a 2 GiB VEC4 accessor with one sparse entry per 4 KiB page (writes every page). */
function sparseCommitGlb(): Buffer {
  const count = 2 ** 27;
  const n = count / 256;
  const idx = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) idx.writeUInt32LE(i * 256, i * 4);
  const vals = Buffer.alloc(n * 16, 1);
  const json = baseGltf();
  json['buffers'] = [{ byteLength: 36 + idx.length + vals.length }];
  json.bufferViews.push(
    { buffer: 0, byteOffset: 36, byteLength: idx.length },
    { buffer: 0, byteOffset: 36 + idx.length, byteLength: vals.length },
  );
  json.accessors.push({
    componentType: 5126,
    count,
    type: 'VEC4',
    sparse: { count: n, indices: { bufferView: 1, componentType: 5125 }, values: { bufferView: 2 } },
  });
  return glbOf(json, Buffer.concat([TRI, idx, vals]));
}

function meshoptBombGlb(): Buffer {
  const json = baseGltf({
    extensionsUsed: ['EXT_meshopt_compression'],
    extensionsRequired: ['EXT_meshopt_compression'],
  });
  json.bufferViews[0] = {
    buffer: 1,
    byteLength: 16 * 2 ** 27,
    extensions: {
      EXT_meshopt_compression: {
        buffer: 0,
        byteOffset: 0,
        byteLength: 36,
        byteStride: 16,
        count: 2 ** 27,
        mode: 'ATTRIBUTES',
      },
    },
  };
  (json['buffers'] as unknown[]).push({
    byteLength: 16 * 2 ** 27,
    extensions: { EXT_meshopt_compression: { fallback: true } },
  });
  return glbOf(json, TRI);
}

/** Peak RSS of this process while `work` runs (the worker thread's memory is part of it). */
async function peakRss<T>(work: () => Promise<T>): Promise<{ result: T; growthMb: number }> {
  const before = process.memoryUsage().rss;
  let peak = before;
  const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 10);
  try {
    const result = await work();
    peak = Math.max(peak, process.memoryUsage().rss);
    return { result, growthMb: (peak - before) / 1024 / 1024 };
  } finally {
    clearInterval(timer);
  }
}

describe('hostile GLB: library allocations driven by declared sizes are charged before reading (MAJOR-1)', () => {
  const runner = () => new ConversionRunner({ ...LIMITS, maxMemoryMb: 256 });

  it('sparse-commit-2g (10.5 MB, a 2 GiB sparse accessor) → RESOURCE_LIMIT before anything is allocated', async () => {
    const file = sparseCommitGlb();
    expect(file.length).toBeLessThan(11 * 1024 * 1024);
    const { result, growthMb } = await peakRss(() => convert(file, 'glb', runner()));
    expect(budgetRefused(result), JSON.stringify({ ...result, glb: undefined })).toBe(true);
    // Without the pre-check the worker commits ~2.3 GB (container OOM-killed at 1 GiB); with it, a few copies of 10 MB.
    expect(growthMb).toBeLessThan(256);
  });

  it.each([
    [
      'a zero-filled 2 GiB accessor (no bufferView)',
      () => withAccessor({ componentType: 5126, count: 2 ** 27, type: 'VEC4' }),
    ],
    ['an unused 4 GiB accessor', () => withAccessor({ componentType: 5126, count: 2 ** 28, type: 'VEC4' })],
    [
      'a sparse 2 GiB accessor',
      () =>
        withAccessor({
          componentType: 5126,
          count: 2 ** 27,
          type: 'VEC4',
          sparse: { count: 1, indices: { bufferView: 0, componentType: 5125 }, values: { bufferView: 0 } },
        }),
    ],
    ['a Meshopt bufferView decoding to 2 GiB', meshoptBombGlb],
  ])('%s → refused over the budget', async (_, make) => {
    expect(budgetRefused(await convert(make(), 'glb', runner()))).toBe(true);
  });

  it.each([
    ['an accessor count that is not an integer', () => withAccessor({ componentType: 5126, count: 1.5, type: 'VEC4' })],
    ['an unknown component type', () => withAccessor({ componentType: 1, count: 3, type: 'VEC3' })],
    [
      'a bogus JSON chunk length',
      () => {
        const b = glbOf(baseGltf(), TRI);
        b.writeUInt32LE(0x7fffffff, 12);
        return b;
      },
    ],
    [
      'external buffer and image URIs (never fetched or read)',
      () => {
        const json = baseGltf({
          buffers: [{ byteLength: 36 }, { byteLength: 36, uri: 'http://127.0.0.1:9/x.bin' }],
          images: [{ uri: '../../../../etc/passwd' }],
          textures: [{ source: 0 }],
        });
        json.bufferViews.push({ buffer: 1, byteLength: 36 });
        return glbOf(json, TRI);
      },
    ],
    [
      'a data: URI buffer (was ERROR)',
      () => {
        const json = baseGltf({
          buffers: [
            { byteLength: 36 },
            { byteLength: 36, uri: `data:application/octet-stream;base64,${TRI.toString('base64')}` },
          ],
        });
        json.bufferViews.push({ buffer: 1, byteLength: 36 });
        return glbOf(json, TRI);
      },
    ],
  ])('%s → INVALID_FILE', async (_, make) => {
    expect(await convert(make(), 'glb', runner())).toMatchObject({ kind: 'failed', reason: 'INVALID_FILE' });
  });

  it('a small valid GLB with a sparse accessor is still re-coded (the pre-check charges, it does not refuse)', async () => {
    const result = await convert(
      withAccessor({
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        sparse: { count: 1, indices: { bufferView: 0, componentType: 5125 }, values: { bufferView: 0 } },
      }),
      'glb',
      runner(),
    );
    expect(['converted', 'unchanged']).toContain(result.kind);
  });
});

describe('hostile OBJ: high valence, degenerate and duplicate triangles stay linear (MINOR-3)', () => {
  const timed = async (obj: string) => {
    const started = Date.now();
    const result = await convert(obj);
    return { result, ms: Date.now() - started };
  };

  it('40 000 degenerate triangles on one vertex (320 KB, 46 s before) → INVALID_FILE (nothing left) within 5 s', async () => {
    const { result, ms } = await timed(`v 0 0 0\n${'f 1 1 1\n'.repeat(40_000)}`);
    expect(result).toMatchObject({ kind: 'failed', reason: 'INVALID_FILE' });
    expect(ms).toBeLessThan(ciMs(5_000));
  });

  it('a valid fan of 100 000 triangles around one vertex converts within 10 s', async () => {
    const n = 100_000;
    let obj = 'v 0 0 0\n';
    for (let i = 0; i <= n; i++) obj += `v ${Math.cos(i / n)} ${Math.sin(i / n)} 0\n`;
    for (let i = 0; i < n; i++) obj += `f 1 ${i + 2} ${i + 3}\n`;
    const { result, ms } = await timed(obj);
    expect(result.kind).toBe('converted');
    expect(ms).toBeLessThan(ciMs(10_000));
  });

  it('one position with 60 000 texture coordinates, every face twice (uv-chain, TIMEOUT before) converts within 10 s; duplicates dropped', async () => {
    const n = 60_000;
    const lines = ['v 0 0 0', 'v 1 0 0', 'v 0 1 0'];
    for (let i = 0; i < n; i++) lines.push(`vt ${i / n} 0`);
    for (let r = 0; r < 2; r++) for (let i = 1; i <= n; i++) lines.push(`f 1/${i} 2/1 3/1`);
    const { result, ms } = await timed(`${lines.join('\n')}\n`);
    expect(ms).toBeLessThan(ciMs(10_000));
    const glb = await readGlb(converted(result));
    expect(glb.indices.length / 3).toBe(n);
  });

  it('one position with 200 000 distinct texture coordinates: corner lookup stays linear (chain cap) within 3 s', async () => {
    const n = 200_000;
    const lines = ['v 0 0 0'];
    for (let i = 0; i < n + 1; i++) lines.push(`v ${i + 1} 1 0`);
    for (let i = 0; i < n; i++) lines.push(`vt ${i / n} 0`);
    for (let i = 1; i <= n; i++) lines.push(`f 1/${i} ${i + 1}/1 ${i + 2}/1`);
    const builder = new ObjGeometryBuilder(new MemoryBudget(512 * 1024 * 1024));
    const started = threadCpuMs(); // CPU time, not wall-clock (#497): the wait for a core does not count
    builder.feed(`${lines.join('\n')}\n`);
    const g = builder.finish();
    expect(threadCpuMs() - started).toBeLessThan(ciMs(3_000));
    expect(g.triangleCount).toBe(n);
  });

  it('a mirrored face (opposite winding) is not a duplicate: both sides stay', async () => {
    const glb = await readGlb(converted(await convert('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\nf 2 3 1\nf 1 3 2\n')));
    expect(glb.indices.length / 3).toBe(2);
  });

  it.each([
    ['NaN', 'v NaN 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'],
    ['a value beyond float32 (1e39, NIT-2)', 'v 1e39 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'],
    ['an index of 1e300', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 1e300\n'],
    ['a negative index out of range', 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf -1 -2 -4\n'],
  ])('%s → INVALID_FILE', async (_, obj) => {
    expect(await convert(obj)).toMatchObject({ kind: 'failed', reason: 'INVALID_FILE' });
  });

  it('mtllib with a path or URL is never resolved: the OBJ converts', async () => {
    const obj = 'mtllib /etc/passwd\nmtllib http://127.0.0.1:9/x.mtl\nusemtl a\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
    expect((await convert(obj)).kind).toBe('converted');
  });
});

describe('the timeout counts from the request, waiting for the slot included (MINOR-3, job timeout)', () => {
  it('a conversion that waited longer than the timeout behind another ends TIMEOUT without starting', async () => {
    // NIT-5: the two runs have different limits (read at each run's start), so the outcome does not depend on which of
    // two equal timers fires first: the first holds the slot for up to a minute, the second may wait 300 ms.
    const runner = new ConversionRunner({ ...LIMITS, timeoutMs: 60_000 });
    const holder = new AbortController();
    async function* stalled(): AsyncGenerator<Uint8Array> {
      yield Buffer.from('v 0 0 0\n');
      await new Promise(() => undefined);
    }
    const first = runner.run(stalled(), { kind: 'obj', name: 'a', signal: holder.signal });
    runner.limits = { ...LIMITS, timeoutMs: 300 };
    let started = false;
    async function* second(): AsyncGenerator<Uint8Array> {
      started = true;
      yield Buffer.from(gridObj(2));
    }
    const b = await runner.run(second(), { kind: 'obj', name: 'b', signal: never });
    expect(b).toMatchObject({ kind: 'failed', reason: 'TIMEOUT' });
    expect(started).toBe(false);
    holder.abort(new Error('test done'));
    await expect(first).rejects.toThrow('test done');
  });
});

// ---------------------------------------------------------------- strict GLB allowlist (DEVCR-M2-12 round 2, MAJOR-1b)

/**
 * gen3.mjs: a SCALAR UNSIGNED_BYTE sparse accessor whose `sparse.values` override type/componentType (MAT4 float);
 * gltf-transform builds the values from `{ ...accessor, ...sparse.values }`, so it would allocate 64 × the charged size.
 */
function sparseOverrideGlb(mb: number, values: Record<string, unknown> = { type: 'MAT4', componentType: 5126 }) {
  const binLength = mb * 1024 * 1024;
  const n = binLength / 4;
  const json = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: binLength }],
    bufferViews: [
      { buffer: 0, byteLength: 36 },
      { buffer: 0, byteLength: binLength, byteStride: 4 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [0, 0, 0] },
      {
        componentType: 5121,
        count: n,
        type: 'SCALAR',
        sparse: { count: n, indices: { bufferView: 1, componentType: 5125 }, values: { bufferView: 1, ...values } },
      },
    ],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ mesh: 0 }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  return glbOf(json, Buffer.alloc(binLength));
}

describe('GLB pre-check is an allowlist of what gltf-transform reads (MAJOR-1b)', () => {
  const runner = () => new ConversionRunner({ ...LIMITS, maxMemoryMb: 256 });
  const expectRefused = async (file: Buffer) => {
    const { result, growthMb } = await peakRss(() => convert(file, 'glb', runner()));
    expect(
      result.kind === 'failed' && ['INVALID_FILE', 'RESOURCE_LIMIT'].includes(result.reason),
      JSON.stringify(result),
    ).toBe(true);
    expect(growthMb).toBeLessThan(256);
    return result;
  };

  it('gen3 sparse-override (16 MB: sparse.values override type and componentType) → refused, nothing committed', async () => {
    const result = await expectRefused(sparseOverrideGlb(16));
    expect(result).toMatchObject({ reason: 'INVALID_FILE' });
  });

  it.each([
    ['sparse.values overriding only type', { type: 'MAT4' }],
    ['sparse.values overriding only componentType', { componentType: 5126 }],
    ['sparse.values with any other key (normalized)', { normalized: true }],
    ['sparse.values overriding count', { count: 1 }],
  ])('%s → INVALID_FILE', async (_, values) => {
    expect(await expectRefused(sparseOverrideGlb(1, values))).toMatchObject({ reason: 'INVALID_FILE' });
  });

  const sparseOn = (indices: Record<string, unknown>, extraBufferView: Record<string, unknown> = {}) => {
    const json = baseGltf();
    json['buffers'] = [{ byteLength: 36 }];
    Object.assign(json.bufferViews[0]!, extraBufferView);
    json.accessors.push({
      componentType: 5126,
      count: 3,
      type: 'VEC3',
      sparse: { count: 1, indices: { bufferView: 0, ...indices }, values: { bufferView: 0 } },
    });
    return glbOf(json, TRI);
  };

  it.each([
    ['sparse.indices with a float componentType', { componentType: 5126 }],
    ['sparse.indices overriding type', { componentType: 5125, type: 'MAT4' }],
    ['sparse.indices without componentType', {}],
  ])('%s → INVALID_FILE', async (_, indices) => {
    expect(await expectRefused(sparseOn(indices))).toMatchObject({ reason: 'INVALID_FILE' });
  });

  it.each([
    ['byteStride 2 (below 4)', 2],
    ['byteStride 6 (not a multiple of 4)', 6],
    ['byteStride 256 (above 252)', 256],
    ['byteStride 4, smaller than the VEC3 float element (12)', 4],
  ])('a bufferView with %s → INVALID_FILE', async (_, byteStride) => {
    const json = baseGltf();
    json.bufferViews[0]!['byteStride'] = byteStride;
    expect(await expectRefused(glbOf(json, TRI))).toMatchObject({ reason: 'INVALID_FILE' });
  });

  it.each([
    [
      'an accessor reading past its bufferView',
      () => withAccessor({ bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' }),
    ],
    [
      'an accessor with an unknown key',
      () => withAccessor({ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', stride: 64 }),
    ],
    [
      'a bufferView past its buffer',
      () => {
        const json = baseGltf();
        json.bufferViews[0]!['byteLength'] = 1024;
        return glbOf(json, TRI);
      },
    ],
    [
      'a buffer larger than the BIN chunk',
      () => {
        const json = baseGltf();
        json['buffers'] = [{ byteLength: 1024 }];
        return glbOf(json, TRI);
      },
    ],
    [
      'a bufferView with an unknown key',
      () => {
        const json = baseGltf();
        json.bufferViews[0]!['byteStrideX'] = 4;
        return glbOf(json, TRI);
      },
    ],
  ])('%s → INVALID_FILE', async (_, make) => {
    expect(await expectRefused(make())).toMatchObject({ reason: 'INVALID_FILE' });
  });
});

// ------------------------------------------------------------------------- exhaustive audit (DEVCR-M2-12 round 3b)

/** gen4: one SCALAR UNSIGNED_BYTE attribute over the whole BIN (the writer pads every element to 4 bytes, G3). */
function padGlb(mb: number): Buffer {
  const n = mb * 1024 * 1024;
  const bin = Buffer.alloc(n);
  for (let i = 0; i < n; i += 4096) bin[i] = i & 255;
  return glbOf(
    {
      asset: { version: '2.0' },
      buffers: [{ byteLength: n }],
      bufferViews: [{ buffer: 0, byteLength: n }],
      accessors: [{ bufferView: 0, componentType: 5121, count: n, type: 'SCALAR' }],
      meshes: [{ primitives: [{ attributes: { _X: 0 } }] }],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    },
    bin,
  );
}

/** gen5: a dense strip of `v` float VEC3 vertices with uint32 indices (legit 4-byte data, G4). */
function denseGlb(v: number): Buffer {
  const pos = new Float32Array(v * 3);
  for (let i = 0; i < v; i++) {
    pos[i * 3] = Math.cos(i);
    pos[i * 3 + 1] = Math.sin(i);
    pos[i * 3 + 2] = i / v;
  }
  const t = v - 2;
  const idx = new Uint32Array(t * 3);
  for (let i = 0; i < t; i++) idx.set([i, i + 1, i + 2], i * 3);
  const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(idx.buffer)]);
  return glbOf(
    {
      asset: { version: '2.0' },
      buffers: [{ byteLength: bin.length }],
      bufferViews: [
        { buffer: 0, byteLength: pos.byteLength, target: 34962 },
        { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength, target: 34963 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: v, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 1] },
        { bufferView: 1, componentType: 5125, count: t * 3, type: 'SCALAR' },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    },
    bin,
  );
}

/** gen7: `k` images, each on its own bufferView of `mb` MB (or all on one view with `shared`, G1). */
function imagesGlb(mb: number, k: number, shared = false): Buffer {
  const length = Math.floor(mb * 1024 * 1024);
  const views = shared ? 1 : k;
  const bin = Buffer.alloc(36 + length * views, 7);
  TRI.copy(bin, 0);
  return glbOf(
    {
      asset: { version: '2.0' },
      buffers: [{ byteLength: bin.length }],
      bufferViews: [
        { buffer: 0, byteLength: 36 },
        ...Array.from({ length: views }, (_, i) => ({ buffer: 0, byteOffset: 36 + i * length, byteLength: length })),
      ],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
      images: Array.from({ length: k }, (_, i) => ({ bufferView: shared ? 1 : 1 + i, mimeType: 'image/png' })),
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    },
    bin,
  );
}

/** gen8: EXT_structural_metadata with `k` properties all on one `mb` MB bufferView (each copied, G2). */
function metadataGlb(mb: number, k: number): Buffer {
  const length = mb * 1024 * 1024;
  const bin = Buffer.alloc(length, 7);
  TRI.copy(bin, 0);
  const props: Record<string, unknown> = {};
  const tableProps: Record<string, unknown> = {};
  for (let i = 0; i < k; i++) {
    props[`p${i}`] = { type: 'SCALAR', componentType: 'UINT8' };
    tableProps[`p${i}`] = { values: 1 };
  }
  return glbOf(
    {
      asset: { version: '2.0' },
      extensionsUsed: ['EXT_structural_metadata'],
      extensions: {
        EXT_structural_metadata: {
          schema: { id: 's', classes: { c: { properties: props } } },
          propertyTables: [{ class: 'c', count: length, properties: tableProps }],
        },
      },
      buffers: [{ byteLength: length }],
      bufferViews: [
        { buffer: 0, byteLength: 36 },
        { buffer: 0, byteLength: length },
      ],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    },
    bin,
  );
}

/** gen12: every corner its own vertex with uv and normal, short numbers (vertex-heavy OBJ, G5). */
function vertsObj(mb: number): string {
  const target = mb * 1e6;
  const parts: string[] = [];
  let written = 0;
  for (let n = 0; written < target; n += 3) {
    let block = '';
    for (let k = 0; k < 3; k++) {
      const i = n + k;
      block += `v ${i % 97} ${i % 89} ${i % 83}\nvt 0.${i % 9} 0.${i % 7}\nvn 0 0 1\n`;
    }
    block += `f ${n + 1}/${n + 1}/${n + 1} ${n + 2}/${n + 2}/${n + 2} ${n + 3}/${n + 3}/${n + 3}\n`;
    parts.push(block);
    written += block.length;
  }
  return parts.join('');
}

/** gen9: 1000 vertices and as many distinct small-index triangles as fit (face-heavy OBJ, G5). */
function facesObj(mb: number): string {
  const target = mb * 1e6;
  const v = 1000;
  const parts: string[] = [];
  for (let i = 0; i < v; i++) parts.push(`v ${Math.cos(i)} ${Math.sin(i)} ${i / v}\n`);
  let written = 0;
  let [a, b, c] = [1, 2, 3];
  while (written < target) {
    const line = `f ${a} ${b} ${c}\n`;
    parts.push(line);
    written += line.length;
    if (++c > v) {
      if (++b >= v) {
        a++;
        b = a + 1;
      }
      c = b + 1;
    }
  }
  return parts.join('');
}

/** gen13: valence ~`valence` on every vertex (the vertex cache optimisation costs Σ valence², C1). */
function valenceObj(mb: number, valence: number): string {
  const target = mb * 1e6;
  const v = Math.max(4, Math.floor((3 * (target / 20)) / valence));
  const parts: string[] = [];
  for (let i = 0; i < v; i++) parts.push(`v ${Math.cos(i)} ${Math.sin(i)} ${(i % 101) / 101}\n`);
  let written = 0;
  outer: for (let d = 1; ; d++)
    for (let i = 0; i < v; i++) {
      const line = `f ${i + 1} ${((i + d) % v) + 1} ${((i + d + 1) % v) + 1}\n`;
      parts.push(line);
      written += line.length;
      if (written >= target) break outer;
    }
  return parts.join('');
}

/** gen11: a zero-filled 1-byte accessor of `count` elements (only zero pages; CPU in the writer, C2). */
const zeroCountGlb = (count: number) => withAccessor({ componentType: 5121, count, type: 'SCALAR' });

const charged = (r: RunResult): number =>
  (r.kind === 'failed' ? (r.peakBudgetBytes ?? 0) : r.stats.peakBudgetBytes) / 1024 / 1024;

/** Memory a worker may use beyond what the budget charged: its isolate, heap (limit), wasm modules, the 1 MiB batches. */
const C_MB = 96;

describe('every generator of the audit: memory used ≤ charged + constant, CPU linear (round 3b, D7)', () => {
  const run = async (input: Buffer | string, kind: SourceKind, maxMemoryMb = 512) => {
    const runner = new ConversionRunner({ timeoutMs: 120_000, maxHeapMb: 64, maxMemoryMb });
    const started = Date.now();
    const { result, growthMb } = await peakRss(() => convert(input, kind, runner));
    return { result, growthMb, ms: Date.now() - started };
  };
  const expectBounded = (r: Awaited<ReturnType<typeof run>>, cMb = C_MB) =>
    expect(r.growthMb, `${JSON.stringify({ ...r.result, glb: undefined })} grew ${r.growthMb} MB`).toBeLessThanOrEqual(
      charged(r.result) + cMb,
    );

  it.each([
    ['pad (gen4, 8 MB of 1-byte data)', () => padGlb(8), 'glb', ['converted', 'unchanged', 'RESOURCE_LIMIT']],
    ['dense (gen5, 1M float vertices)', () => denseGlb(1_000_000), 'glb', ['converted', 'unchanged']],
    ['4 images of 7 MB (gen7)', () => imagesGlb(7, 4), 'glb', ['converted', 'unchanged']],
    ['1500 images on one 1 MB view (gen7, G1)', () => imagesGlb(1, 1500, true), 'glb', ['unchanged']],
    ['1500 metadata properties on one 1 MB view (gen8, G2)', () => metadataGlb(1, 1500), 'glb', ['unchanged']],
    ['vertex-heavy OBJ (gen12, 20 MB)', () => vertsObj(20), 'obj', ['converted', 'RESOURCE_LIMIT']],
    ['face-heavy OBJ (gen9, 20 MB)', () => facesObj(20), 'obj', ['converted', 'RESOURCE_LIMIT']],
    [
      'a zero-filled 50M-element accessor (gen11)',
      () => zeroCountGlb(50_000_000),
      'glb',
      ['RESOURCE_LIMIT', 'unchanged'],
    ],
    ['sparse-override (gen3, 4 MB)', () => sparseOverrideGlb(4), 'glb', ['INVALID_FILE']],
    ['sparse-commit (gen2)', () => sparseCommitGlb(), 'glb', ['RESOURCE_LIMIT', 'unchanged']],
  ] as const)('%s', async (_, make, kind, outcomes) => {
    const r = await run(make(), kind);
    expect(outcomes as readonly string[]).toContain(r.result.kind === 'failed' ? r.result.reason : r.result.kind);
    expectBounded(r);
  });

  it('two images on one bufferView → INVALID_FILE; more than 64 images → unchanged (G1)', async () => {
    expect((await run(imagesGlb(0.01, 2, true), 'glb')).result).toMatchObject({
      kind: 'failed',
      reason: 'INVALID_FILE',
    });
    expect((await run(imagesGlb(0.01, 65), 'glb')).result).toMatchObject({ kind: 'unchanged' });
  });

  it('a GLB over 32 MB is not re-coded and not even parsed (unchanged, R28)', async () => {
    const r = await run(padGlb(40), 'glb');
    expect(r.result).toMatchObject({ kind: 'unchanged' });
    expect(r.result.kind === 'unchanged' && r.result.reason).toMatch(/not re-coded/);
    expect(r.growthMb).toBeLessThan(64);
  });

  it('an extension outside the allowlist → unchanged; KHR_materials_* is re-coded', async () => {
    const json = baseGltf({ extensionsUsed: ['VENDOR_unknown'] });
    expect((await run(glbOf(json, TRI), 'glb')).result).toMatchObject({ kind: 'unchanged' });
    const ok = baseGltf({
      extensionsUsed: ['KHR_materials_emissive_strength'],
      materials: [{ extensions: { KHR_materials_emissive_strength: { emissiveStrength: 2 } } }],
    });
    (ok['meshes'] as { primitives: Record<string, unknown>[] }[])[0]!.primitives[0]!['material'] = 0;
    expect(['converted', 'unchanged']).toContain((await run(glbOf(ok, TRI), 'glb')).result.kind);
  });

  it('valence ~650 on every vertex (gen13, 20 MB; 102 s at 40 MB before) converts in seconds (C1)', async () => {
    const r = await run(valenceObj(20, 650), 'obj');
    expect(r.result.kind).toBe('converted');
    // About 1 s on a developer machine, over 11 s on a busy runner; about 55 s with the quadratic cache optimisation.
    expect(r.ms).toBeLessThan(ciMs(10_000));
  });

  it('a mesh with poles (UV sphere, 128 triangles on each pole) still converts', async () => {
    const seg = 128;
    const rings = 32;
    const lines = ['v 0 0 1', 'v 0 0 -1'];
    for (let r = 1; r < rings; r++)
      for (let s = 0; s < seg; s++) {
        const th = (Math.PI * r) / rings;
        const ph = (2 * Math.PI * s) / seg;
        lines.push(`v ${Math.sin(th) * Math.cos(ph)} ${Math.sin(th) * Math.sin(ph)} ${Math.cos(th)}`);
      }
    const at = (r: number, s: number) => 3 + (r - 1) * seg + (s % seg);
    for (let s = 0; s < seg; s++) lines.push(`f 1 ${at(1, s)} ${at(1, s + 1)}`);
    for (let r = 1; r < rings - 1; r++)
      for (let s = 0; s < seg; s++) lines.push(`f ${at(r, s)} ${at(r + 1, s)} ${at(r + 1, s + 1)} ${at(r, s + 1)}`);
    for (let s = 0; s < seg; s++) lines.push(`f 2 ${at(rings - 1, s + 1)} ${at(rings - 1, s)}`);
    expect((await run(`${lines.join('\n')}\n`, 'obj')).result.kind).toBe('converted');
  });

  // Each charge must refuse BEFORE allocating: at a budget between the full charge and the charge without that term, the
  // file ends RESOURCE_LIMIT (deterministic: the charges are exact byte counts). A missing term lets it run instead.
  // Charged peaks measured: pad 12 → 408 MB (120 with writer × 1), 4 × 7 MB images → 224 (56 without the image
  // term), vertex-heavy 20 MB OBJ → 141 (69 without the writer, 134 without the reorder outputs).
  it.each([
    ['pad 12 MB, budget 200 (writer: padded × 5 + output × 3)', () => padGlb(12), 'glb', 200],
    ['4 images of 7 MB, budget 128 (image bytes × 4 + output)', () => imagesGlb(7, 4), 'glb', 128],
    ['vertex-heavy OBJ 20 MB, budget 100 (OBJ writer)', () => vertsObj(20), 'obj', 100],
    ['vertex-heavy OBJ 20 MB, budget 137 (reorder outputs)', () => vertsObj(20), 'obj', 137],
  ] as const)('small budget: %s → RESOURCE_LIMIT before allocating', async (_, make, kind, budget) => {
    const r = await run(make(), kind, budget);
    expect(budgetRefused(r.result), JSON.stringify({ ...r.result, glb: undefined })).toBe(true);
    expectBounded(r);
  });
});

// ------------------------------------------------------------------------------------- textures with a plain fallback

/** A 2 × 2 red PNG. */
function png(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
  const row = [0, 255, 0, 0, 255, 0, 0];
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([...row, ...row]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A grid of float triangles (re-coded smaller) with one texture: a PNG and, through `extension`, another image. */
function twoSourceGlb(
  extension: string,
  mimeType: string,
  {
    fallback = true,
    required = false,
    fallbackType = 'image/png',
  }: { fallback?: boolean; required?: boolean; fallbackType?: 'image/png' | 'image/jpeg' } = {},
): Buffer {
  const side = 40;
  const positions = Buffer.alloc(side * side * 12);
  const uvs = Buffer.alloc(side * side * 8);
  for (let i = 0; i < side * side; i++) {
    positions.writeFloatLE(i % side, i * 12);
    positions.writeFloatLE(Math.floor(i / side), i * 12 + 4);
    uvs.writeFloatLE((i % side) / side, i * 8);
    uvs.writeFloatLE(Math.floor(i / side) / side, i * 8 + 4);
  }
  const indices = Buffer.alloc((side - 1) * (side - 1) * 6 * 2);
  let at = 0;
  for (let y = 0; y < side - 1; y++)
    for (let x = 0; x < side - 1; x++) {
      const v = y * side + x;
      for (const i of [v, v + 1, v + side, v + 1, v + side + 1, v + side]) at = indices.writeUInt16LE(i, at);
    }
  // The other image is only carried along: its bytes are never decoded here.
  const other = Buffer.alloc(4096, 7);
  const plain = fallbackType === 'image/png' ? png() : quadrantTexture().file;
  const parts = [positions, uvs, indices, other, ...(fallback ? [plain] : [])];
  let length = 0;
  const bufferViews = parts.map((part) => {
    const view = { buffer: 0, byteOffset: length, byteLength: part.length };
    length += Math.ceil(part.length / 4) * 4;
    return view;
  });
  const bin = Buffer.alloc(length);
  parts.forEach((part, i) => part.copy(bin, bufferViews[i]!.byteOffset));
  return glbOf(
    {
      asset: { version: '2.0' },
      extensionsUsed: [extension],
      ...(required ? { extensionsRequired: [extension] } : {}),
      buffers: [{ byteLength: length }],
      bufferViews,
      accessors: [
        { bufferView: 0, componentType: 5126, count: side * side, type: 'VEC3', min: [0, 0, 0], max: [39, 39, 0] },
        { bufferView: 1, componentType: 5126, count: side * side, type: 'VEC2' },
        { bufferView: 2, componentType: 5123, count: indices.length / 2, type: 'SCALAR' },
      ],
      images: [{ bufferView: 3, mimeType }, ...(fallback ? [{ bufferView: 4, mimeType: fallbackType }] : [])],
      textures: [{ ...(fallback ? { source: 1 } : {}), extensions: { [extension]: { source: 0 } } }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    },
    bin,
  );
}

/**
 * The MIME type of the image the viewer's loader takes for the base colour texture: the WebP or AVIF one (the browser
 * shows both), else the plain `source`; never KTX2, for which the viewer has no loader (#605).
 */
function viewerImage(glb: Uint8Array): string | undefined {
  const json = glbJson(glb) as unknown as {
    images: { mimeType: string }[];
    textures: { source?: number; extensions?: Record<string, { source: number }> }[];
    materials: { pbrMetallicRoughness: { baseColorTexture: { index: number } } }[];
  };
  const texture = json.textures[json.materials[0]!.pbrMetallicRoughness.baseColorTexture.index]!;
  const source =
    texture.extensions?.EXT_texture_webp?.source ?? texture.extensions?.EXT_texture_avif?.source ?? texture.source;
  return source === undefined ? undefined : json.images[source]?.mimeType;
}

describe('a re-coded GLB keeps a texture the viewer can load (#624)', () => {
  it('KTX2 with a PNG fallback: the served file has the PNG and no KTX2', async () => {
    const source = twoSourceGlb('KHR_texture_basisu', 'image/ktx2');
    const glb = converted(await convert(source, 'glb'));
    const json = glbJson(glb);
    expect(viewerImage(glb)).toBe('image/png');
    expect(json.extensionsUsed).not.toContain('KHR_texture_basisu');
    expect(json.images).toHaveLength(1);
    const doc = (await readGlb(glb)).doc;
    expect(Buffer.from(doc.getRoot().listTextures()[0]!.getImage()!)).toEqual(png());
  });

  it('KTX2 with a JPEG fallback is re-coded as well', async () => {
    const source = twoSourceGlb('KHR_texture_basisu', 'image/ktx2', { fallbackType: 'image/jpeg' });
    expect(viewerImage(converted(await convert(source, 'glb')))).toBe('image/jpeg');
  });

  it.each([
    ['KTX2 without a fallback', { fallback: false }],
    ['required KTX2', { required: true }],
  ])('%s is left as uploaded', async (_, options) => {
    const source = twoSourceGlb('KHR_texture_basisu', 'image/ktx2', options);
    expect((await convert(source, 'glb')).kind).toBe('unchanged');
  });

  it.each([
    ['EXT_texture_webp', 'image/webp'],
    ['EXT_texture_avif', 'image/avif'],
  ])('%s with a PNG fallback: the viewer can load the texture of the result', async (extension, mimeType) => {
    const glb = converted(await convert(twoSourceGlb(extension, mimeType), 'glb'));
    expect(viewerImage(glb)).toBe(mimeType);
  });
});
