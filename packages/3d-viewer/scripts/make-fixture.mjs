// @ts-check
// Generates fixtures/sample_model.glb: a UV sphere with an embedded 64 × 64 PNG texture (a colour gradient with a
// grid), a few tens of kB. Stories and the WebGL render check use it instead of the old system's 3.7 MB scan
// (DEVCR-V3, open point 3): the scene has only ambient light, so the colour variety the check needs comes from the
// texture. Deterministic output; run `node scripts/make-fixture.mjs` after changing it and commit the result.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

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

// ---- binary buffer (4-byte aligned views) ----
const pad4 = (/** @type {Buffer} */ b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
const views = [
  pad4(Buffer.from(new Float32Array(positions).buffer)),
  pad4(Buffer.from(new Float32Array(normals).buffer)),
  pad4(Buffer.from(new Float32Array(uvs).buffer)),
  pad4(Buffer.from(new Uint16Array(indices).buffer)),
  pad4(png),
];
let offset = 0;
const bufferViews = views.map((view, i) => {
  const entry = {
    buffer: 0,
    byteOffset: offset,
    byteLength: i === 4 ? png.length : view.length,
    ...(i < 3 ? { target: 34962 } : i === 3 ? { target: 34963 } : {}),
  };
  offset += view.length;
  return entry;
});
const bin = Buffer.concat(views);
const count = positions.length / 3;

const gltf = {
  asset: { version: '2.0', generator: 'mish 3d-viewer make-fixture.mjs' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0, name: 'sample' }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
  materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } }],
  textures: [{ source: 0, sampler: 0 }],
  samplers: [{ magFilter: 9729, minFilter: 9729, wrapS: 10497, wrapT: 10497 }],
  images: [{ bufferView: 4, mimeType: 'image/png' }],
  accessors: [
    { bufferView: 0, componentType: 5126, count, type: 'VEC3', min: [-1, -1, -1], max: [1, 1, 1] },
    { bufferView: 1, componentType: 5126, count, type: 'VEC3' },
    { bufferView: 2, componentType: 5126, count, type: 'VEC2' },
    { bufferView: 3, componentType: 5123, count: indices.length, type: 'SCALAR' },
  ],
  bufferViews,
  buffers: [{ byteLength: bin.length }],
};

const json = Buffer.from(JSON.stringify(gltf), 'utf8');
const jsonChunk = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
const header = Buffer.alloc(12);
const total = 12 + 8 + jsonChunk.length + 8 + bin.length;
header.write('glTF', 0, 'ascii');
header.writeUInt32LE(2, 4);
header.writeUInt32LE(total, 8);
const chunkHeader = (/** @type {number} */ length, /** @type {number} */ type) => {
  const h = Buffer.alloc(8);
  h.writeUInt32LE(length, 0);
  h.writeUInt32LE(type, 4);
  return h;
};
const glb = Buffer.concat([
  header,
  chunkHeader(jsonChunk.length, 0x4e4f534a),
  jsonChunk,
  chunkHeader(bin.length, 0x004e4942),
  bin,
]);
const out = path.join(import.meta.dirname, '../fixtures/sample_model.glb');
writeFileSync(out, glb);
console.log(`${out}: ${glb.length} bytes (texture ${png.length} bytes, ${count} vertices)`);
