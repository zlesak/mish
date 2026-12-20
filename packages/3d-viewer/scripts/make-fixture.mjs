// @ts-check
// Generates fixtures/sample_areas.png (the areas mask of the callouts story, #286: three patches),
// fixtures/sample_bands.png (#453: a cap, an equator ring and a split area, for the dot-placement story),
// fixtures/sample_main.png (#455: a dark checker as the main texture under sample_bands.png) and fixtures/sample_model.glb: a UV sphere with an embedded 64 × 64 PNG texture (a colour gradient with a
// grid), a few tens of kB, and fixtures/sample_model_meshopt.glb: the same sphere with its geometry compressed by
// EXT_meshopt_compression (M2-6, R28: Meshopt for geometry, the texture stays lossless PNG for the area mask). Stories and the WebGL render check use it instead of the old system's 3.7 MB scan
// (DEVCR-V3, open point 3): the scene has only ambient light, so the colour variety the check needs comes from the
// texture. Deterministic output; run `node scripts/make-fixture.mjs` after changing it and commit the result.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { MeshoptEncoder } from 'meshoptimizer/encoder';

const SEGMENTS = 32;
const RINGS = 16;
const SIZE = 64;

// ---- geometry: positions, normals, UVs, indices ----
const positions = [];
const normals = [];
const uvs = [];
for (let r = 0; r <= RINGS; r++) {
  const v = r / RINGS;
  const phi = v * Math.PI;
  for (let s = 0; s <= SEGMENTS; s++) {
    const u = s / SEGMENTS;
    const theta = u * 2 * Math.PI;
    const x = -Math.cos(theta) * Math.sin(phi);
    const y = Math.cos(phi);
    const z = Math.sin(theta) * Math.sin(phi);
    positions.push(x, y, z);
    normals.push(x, y, z);
    uvs.push(u, v);
  }
}
const indices = [];
for (let r = 0; r < RINGS; r++) {
  for (let s = 0; s < SEGMENTS; s++) {
    const a = r * (SEGMENTS + 1) + s;
    const b = a + SEGMENTS + 1;
    indices.push(a, b, a + 1, b, b + 1, a + 1);
  }
}

// ---- texture: PNG (RGB, filter 0 per row) ----
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (/** @type {Buffer} */ buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (/** @type {string} */ type, /** @type {Buffer} */ data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};
const raw = Buffer.alloc(SIZE * (SIZE * 3 + 1));
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 3 + 1)] = 0;
  for (let x = 0; x < SIZE; x++) {
    const line = x % 8 === 0 || y % 8 === 0;
    const o = y * (SIZE * 3 + 1) + 1 + x * 3;
    raw[o] = line ? 40 : 90 + x * 2;
    raw[o + 1] = line ? 40 : 60 + y * 2;
    raw[o + 2] = line ? 60 : 200 - ((x + y) % 64) * 2;
  }
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 2; // RGB
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

// ---- areas mask for the callouts story (#286): three patches on the side of the sphere the default camera looks at ----
// The default camera sits at azimuth ~56 degrees (u ~ 0.16) a little above the equator (v ~ 0.45; glTF: row = v * height);
// the patches lie left of, on and right of that spot, so all three face the default view and the labels need no turning.
const PATCHES = [
  { color: [0xd2, 0x2d, 0x40], u: [0.04, 0.1], v: [0.25, 0.5] },
  { color: [0x2d, 0x6f, 0xd2], u: [0.13, 0.19], v: [0.45, 0.7] },
  { color: [0x2d, 0xa8, 0x4a], u: [0.22, 0.28], v: [0.25, 0.5] },
];
const areasRaw = Buffer.alloc(SIZE * (SIZE * 3 + 1));
for (let y = 0; y < SIZE; y++) {
  areasRaw[y * (SIZE * 3 + 1)] = 0;
  for (let x = 0; x < SIZE; x++) {
    const u = (x + 0.5) / SIZE;
    const v = (y + 0.5) / SIZE;
    const patch = PATCHES.find((p) => u >= p.u[0] && u < p.u[1] && v >= p.v[0] && v < p.v[1]);
    areasRaw.set(patch?.color ?? [255, 255, 255], y * (SIZE * 3 + 1) + 1 + x * 3);
  }
}
const areasPng = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(areasRaw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

// ---- bands mask for the dot-placement story (#453): areas whose dot is easy to misplace ----
// On the same sphere (glTF: row = v * height, v = 0 at the north pole): a red cap around the north pole, a blue ring
// around the equator (no single anchor faces every view) and a green area split into two patches on opposite sides.
const BANDS_SIZE = 128;
const inBand = (/** @type {number} */ u, /** @type {number} */ v) => {
  if (v < 0.28) return [0xd2, 0x2d, 0x40];
  if (v >= 0.42 && v < 0.58) return [0x2d, 0x6f, 0xd2];
  if (v >= 0.66 && v < 0.88 && ((u >= 0.05 && u < 0.2) || (u >= 0.55 && u < 0.7))) return [0x2d, 0xa8, 0x4a];
  return [255, 255, 255];
};
const bandsRaw = Buffer.alloc(BANDS_SIZE * (BANDS_SIZE * 3 + 1));
for (let y = 0; y < BANDS_SIZE; y++) {
  bandsRaw[y * (BANDS_SIZE * 3 + 1)] = 0;
  for (let x = 0; x < BANDS_SIZE; x++)
    bandsRaw.set(inBand((x + 0.5) / BANDS_SIZE, (y + 0.5) / BANDS_SIZE), y * (BANDS_SIZE * 3 + 1) + 1 + x * 3);
}
const bandsIhdr = Buffer.from(ihdr);
bandsIhdr.writeUInt32BE(BANDS_SIZE, 0);
bandsIhdr.writeUInt32BE(BANDS_SIZE, 4);
const bandsPng = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', bandsIhdr),
  chunk('IDAT', deflateSync(bandsRaw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

// ---- main texture under the bands (#455): a dark two-colour checker, never white and never as light as an area's rim ----
// The story PartsTextureOverMain shows sample_bands.png over it: between the bands this checker must show, and no pixel
// may be light (the white of the bands texture bleeding into an area's edge would be).
/** An RGB PNG of `size`² from a colour per texel centre (u, v in 0–1, rows from the top). */
const rgbPng = (/** @type {number} */ size, /** @type {(u: number, v: number) => number[]} */ colourAt) => {
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++)
      raw.set(colourAt((x + 0.5) / size, (y + 0.5) / size), y * (size * 3 + 1) + 1 + x * 3);
  }
  const header = Buffer.from(ihdr);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};
/** 16 × 16 cells whatever the size. */
const checker = (/** @type {number} */ u, /** @type {number} */ v) =>
  (Math.floor(u * 16) + Math.floor(v * 16)) % 2 ? [0x6e, 0x40, 0x2a] : [0x2a, 0x50, 0x6e];
const mainPng = rgbPng(128, checker);
// The same bands and checker at 2048² (#455 review): on the story's sphere they are sampled *minified* (mipmaps), as a
// real 4096² areas texture is on a real canvas – where the white of the bands would bleed into the edges through the mips.
const bands2kPng = rgbPng(2048, inBand);
const main2kPng = rgbPng(2048, checker);

// ---- GLB container ----
const pad4 = (/** @type {Buffer} */ b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
const count = positions.length / 3;
const streams = [
  { data: Buffer.from(new Float32Array(positions).buffer), stride: 12, count, mode: 'ATTRIBUTES', target: 34962 },
  { data: Buffer.from(new Float32Array(normals).buffer), stride: 12, count, mode: 'ATTRIBUTES', target: 34962 },
  { data: Buffer.from(new Float32Array(uvs).buffer), stride: 8, count, mode: 'ATTRIBUTES', target: 34962 },
  {
    data: Buffer.from(new Uint16Array(indices).buffer),
    stride: 2,
    count: indices.length,
    mode: 'TRIANGLES',
    target: 34963,
  },
];
const accessors = [
  { bufferView: 0, componentType: 5126, count, type: 'VEC3', min: [-1, -1, -1], max: [1, 1, 1] },
  { bufferView: 1, componentType: 5126, count, type: 'VEC3' },
  { bufferView: 2, componentType: 5126, count, type: 'VEC2' },
  { bufferView: 3, componentType: 5123, count: indices.length, type: 'SCALAR' },
];

/**
 * @param {string} name mesh node name
 * @param {boolean} meshopt compress the geometry streams with EXT_meshopt_compression (required extension: a viewer
 *   without the decoder cannot show the model, which is what the story mutant relies on)
 */
function glbFile(name, meshopt) {
  /** @type {Buffer[]} */
  const binParts = [];
  let binOffset = 0;
  const putBin = (/** @type {Buffer} */ data) => {
    const at = binOffset;
    const padded = pad4(data);
    binParts.push(padded);
    binOffset += padded.length;
    return at;
  };
  /** @type {Record<string, unknown>[]} */
  const bufferViews = [];
  let fallbackOffset = 0;
  for (const s of streams) {
    if (!meshopt) {
      bufferViews.push({ buffer: 0, byteOffset: putBin(s.data), byteLength: s.data.length, target: s.target });
      continue;
    }
    const encoded = Buffer.from(MeshoptEncoder.encodeGltfBuffer(new Uint8Array(s.data), s.count, s.stride, s.mode));
    const byteOffset = putBin(encoded);
    bufferViews.push({
      buffer: 1,
      byteOffset: fallbackOffset,
      byteLength: s.data.length,
      ...(s.mode === 'ATTRIBUTES' ? { byteStride: s.stride } : {}),
      target: s.target,
      extensions: {
        EXT_meshopt_compression: {
          buffer: 0,
          byteOffset,
          byteLength: encoded.length,
          byteStride: s.stride,
          count: s.count,
          mode: s.mode,
        },
      },
    });
    fallbackOffset += pad4(s.data).length;
  }
  bufferViews.push({ buffer: 0, byteOffset: putBin(png), byteLength: png.length });
  const bin = Buffer.concat(binParts);

  const gltf = {
    asset: { version: '2.0', generator: 'mish 3d-viewer make-fixture.mjs' },
    ...(meshopt
      ? { extensionsUsed: ['EXT_meshopt_compression'], extensionsRequired: ['EXT_meshopt_compression'] }
      : {}),
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 }],
    images: [{ bufferView: 4, mimeType: 'image/png' }],
    accessors,
    bufferViews,
    buffers: [
      { byteLength: bin.length },
      // The fallback buffer has no data: decoding fills it (EXT_meshopt_compression, extension required).
      ...(meshopt ? [{ byteLength: fallbackOffset, extensions: { EXT_meshopt_compression: { fallback: true } } }] : []),
    ],
  };

  const json = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonChunk = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + bin.length, 8);
  const chunkHeader = (/** @type {number} */ length, /** @type {number} */ type) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(length, 0);
    h.writeUInt32LE(type, 4);
    return h;
  };
  return Buffer.concat([
    header,
    chunkHeader(jsonChunk.length, 0x4e4f534a),
    jsonChunk,
    chunkHeader(bin.length, 0x004e4942),
    bin,
  ]);
}

await MeshoptEncoder.ready;
for (const [file, meshopt] of /** @type {const} */ ([
  ['sample_model.glb', false],
  ['sample_model_meshopt.glb', true],
])) {
  const glb = glbFile(meshopt ? 'sample-meshopt' : 'sample', meshopt);
  const out = path.join(import.meta.dirname, '../fixtures', file);
  writeFileSync(out, glb);
  console.log(`${out}: ${glb.length} bytes (texture ${png.length} bytes, ${count} vertices)`);
}
const areasOut = path.join(import.meta.dirname, '../fixtures/sample_areas.png');
writeFileSync(areasOut, areasPng);
console.log(`${areasOut}: ${areasPng.length} bytes (three patches)`);
const bandsOut = path.join(import.meta.dirname, '../fixtures/sample_bands.png');
writeFileSync(bandsOut, bandsPng);
console.log(`${bandsOut}: ${bandsPng.length} bytes (a cap, a ring, a split area)`);
const mainOut = path.join(import.meta.dirname, '../fixtures/sample_main.png');
writeFileSync(mainOut, mainPng);
console.log(`${mainOut}: ${mainPng.length} bytes (a dark checker, the main texture under the bands)`);
for (const [name, bytes] of [
  ['sample_bands_2k.png', bands2kPng],
  ['sample_main_2k.png', main2kPng],
]) {
  const out = path.join(import.meta.dirname, '../fixtures', /** @type {string} */ (name));
  writeFileSync(out, bytes);
  console.log(`${out}: ${bytes.length} bytes (2048², sampled minified)`);
}
