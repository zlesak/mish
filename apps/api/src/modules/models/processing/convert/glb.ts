// GLB output of the conversion (ADR 0005 R28, M2-12): geometry compressed with Meshopt (`EXT_meshopt_compression`,
// decoded by the viewer's lazy decoder, M2-6), positions and normals quantised (`KHR_mesh_quantization`), texture
// coordinates kept as 32-bit floats. Runs inside the conversion worker (erasable TypeScript only, see obj-geometry.ts).
//
// Only JS/wasm tools (R29): @gltf-transform/core + /extensions and meshoptimizer's wasm encoder. Not
// @gltf-transform/functions: it depends on ndarray-pixels → sharp, a native binary the app image must not carry.
//
// Texture coordinates are never quantised, and v is written as 1 − v: OBJ counts it from the bottom of a picture, glTF
// from its top, and the viewer reads every GLB by the rule of glTF (#677). So a converted model shows the same areas as
// its OBJ (convert.test.ts proves it on the reference model).
import { Document, Logger, NodeIO, type Primitive } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { InvalidModelError, type MemoryBudget, type ObjGeometry } from './obj-geometry.ts';

/** Both names of the Meshopt extension (the viewer decodes either, M2-6 `MESHOPT_EXTENSIONS`). */
export const MESHOPT_EXTENSIONS: ReadonlySet<string> = new Set(['EXT_meshopt_compression', 'KHR_meshopt_compression']);

/**
 * Extensions a re-coded GLB may use (DEVCR-M2-12 round 3b, B): each reads only accessors (charged by the pre-check) or
 * plain JSON (heap). A GLB using any other one is not re-coded (`unchanged`, served as uploaded): some extensions copy
 * bufferViews on read and write (EXT_structural_metadata copies every property table, G2), others need decoders that
 * are not here (Draco) or component types the pre-check refuses (float16/64). Only these are registered for I/O, so an
 * extension the pre-check did not see is never read either.
 */
export const RECODE_EXTENSIONS: ReadonlySet<string> = new Set([
  'EXT_meshopt_compression',
  'KHR_mesh_quantization',
  'KHR_texture_transform',
  'KHR_texture_basisu',
  'EXT_texture_webp',
  'EXT_texture_avif',
  'KHR_materials_variants',
  'KHR_lights_punctual',
  'KHR_node_visibility',
  'KHR_mesh_primitive_restart',
  'KHR_xmp_json_ld',
]);
/**
 * The viewer has no loader for KTX2 (#605), so a KTX2 texture is shown from its plain `source`. The re-coding does not
 * register the extension, which makes the library read that source, and drops the KTX2 images: one texture cannot carry
 * both through it. planGlb leaves a file whose KTX2 texture has no such source as uploaded.
 */
export const BASISU_EXTENSION = 'KHR_texture_basisu';
const KTX2_MIME_TYPE = 'image/ktx2';
export const isRecodeExtension = (name: string): boolean =>
  RECODE_EXTENSIONS.has(name) || /^KHR_materials_[a-z_]+$/.test(name);

async function io(): Promise<NodeIO> {
  await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
  return new NodeIO()
    .setLogger(new Logger(Logger.Verbosity.ERROR))
    .registerExtensions(
      ALL_EXTENSIONS.filter((e) => e.EXTENSION_NAME !== BASISU_EXTENSION && isRecodeExtension(e.EXTENSION_NAME)),
    )
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
}

const meshopt = (doc: Document) =>
  doc
    .createExtension(EXTMeshoptCompression)
    .setRequired(true)
    // QUANTIZE = lossless Meshopt coding of the data as it is (the quantisation is ours, below); FILTER would add lossy
    // filters to float attributes, the texture coordinates included.
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });

/** Signed normalised 16-bit positions: the node's translation and uniform scale restore the original coordinates. */
function quantizePositions(positions: Float32Array<ArrayBuffer>, budget: MemoryBudget) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3)
    for (let a = 0; a < 3; a++) {
      const value = positions[i + a]!;
      if (value < min[a]!) min[a] = value;
      if (value > max[a]!) max[a] = value;
    }
  const center = [0, 1, 2].map((a) => (min[a]! + max[a]!) / 2) as [number, number, number];
  const extent = Math.max(...[0, 1, 2].map((a) => (max[a]! - min[a]!) / 2)) || 1;
  budget.take(positions.length * 2);
  const out = new Int16Array(positions.length);
  for (let i = 0; i < positions.length; i += 3)
    for (let a = 0; a < 3; a++) out[i + a] = Math.round(((positions[i + a]! - center[a]!) / extent) * 32767);
  return { array: out, center, extent };
}

/** Signed normalised 8-bit normals (what gltfpack uses by default; the eye does not see the difference). */
function quantizeNormals(normals: Float32Array<ArrayBuffer>, budget: MemoryBudget): Int8Array<ArrayBuffer> {
  budget.take(normals.length);
  const out = new Int8Array(normals.length);
  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i]!;
    const y = normals[i + 1]!;
    const z = normals[i + 2]!;
    const len = Math.hypot(x, y, z) || 1;
    out[i] = Math.round((x / len) * 127);
    out[i + 1] = Math.round((y / len) * 127);
    out[i + 2] = Math.round((z / len) * 127);
  }
  return out;
}

/** Unsigned normalised 16-bit RGBA vertex colours (alpha 1). */
function quantizeColors(colors: Float32Array<ArrayBuffer>, budget: MemoryBudget): Uint16Array<ArrayBuffer> {
  const count = colors.length / 3;
  budget.take(count * 8);
  const out = new Uint16Array(count * 4);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(Math.min(1, Math.max(0, colors[i * 3 + c]!)) * 65535);
    out[i * 4 + 3] = 65535;
  }
  return out;
}

/** Reorders vertices for the GPU cache and for Meshopt (same triangles, same corner data). */
function reorder<
  T extends Float32Array<ArrayBuffer> | Int16Array<ArrayBuffer> | Int8Array<ArrayBuffer> | Uint16Array<ArrayBuffer>,
>(source: T, itemSize: number, remap: Uint32Array, unique: number): T {
  const out = new (source.constructor as new (n: number) => T)(unique * itemSize);
  for (let i = 0; i < remap.length; i++) {
    const to = remap[i]!;
    if (to === 0xffffffff) continue;
    for (let k = 0; k < itemSize; k++) out[to * itemSize + k] = source[i * itemSize + k]!;
  }
  return out;
}

/** v → 1 − v in place (on the reordered copy): from the rule of OBJ to the rule of glTF (#677). */
function turnV(uvs: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> {
  for (let i = 1; i < uvs.length; i += 2) uvs[i] = 1 - uvs[i]!;
  return uvs;
}

/**
 * Above this many triangles on one vertex the vertex cache optimisation is skipped (only the linear fetch order is
 * applied), because it costs about Σ valence² (DEVCR-M2-12 round 3b, C1: a 40 MB OBJ with valence ~770 everywhere took
 * 102 s). Real meshes have ~6 on average; poles of a UV sphere or fans reach a few dozen to hundreds: they still
 * convert, a little less tightly compressed.
 */
export const MAX_VALENCE = 64;

/** What the GLB writer through Meshopt allocates for `paddedBytes` of accessor data and an output of `outputBytes`. */
export const writerBytes = (paddedBytes: number, outputBytes: number): number => paddedBytes * 5 + outputBytes * 3;

function maxValence(indices: Uint32Array, vertexCount: number, budget: MemoryBudget): number {
  budget.take(vertexCount * 4);
  const valence = new Uint32Array(vertexCount);
  let max = 0;
  for (let i = 0; i < indices.length; i++) {
    const v = ++valence[indices[i]!]!;
    if (v > max) max = v;
  }
  budget.give(vertexCount * 4);
  return max;
}

/** OBJ geometry → a GLB with one mesh, one primitive and a plain white, non-metallic material. */
export async function geometryToGlb(geometry: ObjGeometry, name: string, budget: MemoryBudget): Promise<Uint8Array> {
  const writer = await io();
  const indices = geometry.indices;
  // meshoptimizer works in its own wasm memory (indices and a remap table) and the writer builds the output buffers:
  // ArrayBuffers outside the heap limit, so they are charged too.
  budget.take(indices.byteLength * 2 + geometry.vertexCount * 8);
  // reorder() outputs, one array per attribute (int16 positions 6 B, float uv 8 B, int8 normals 3 B, ushort colours 8 B).
  const V = geometry.vertexCount;
  budget.take(V * (6 + (geometry.uvs ? 8 : 0) + (geometry.normals ? 3 : 0) + (geometry.colors ? 8 : 0)));
  // The writer through Meshopt (DEVCR-M2-12 round 3b, G3/G5): per accessor its elements padded to 4 bytes (positions
  // 6 → 8, normals 3 → 4), a padded copy, the group concat, the wasm encoder's input and output and the compressed copy
  // (× 5), then the core concat and writeBinary's pad and concat of the output (× 3, the output at most the padded size).
  const padded =
    V * (8 + (geometry.uvs ? 8 : 0) + (geometry.normals ? 4 : 0) + (geometry.colors ? 8 : 0)) + indices.byteLength;
  budget.take(writerBytes(padded, padded));
  // Vertex cache + fetch order; `indices` are rewritten in place, `remap[old] = new`. The cache optimisation is
  // quadratic in the triangles around one vertex (DEVCR-M2-12 MINOR-3); above MAX_VALENCE only the linear fetch order
  // is applied (the GLB is still Meshopt-compressed, a little less tightly).
  const cacheOptimise = maxValence(indices, geometry.vertexCount, budget) <= MAX_VALENCE;
  const [remap, unique] = MeshoptEncoder.reorderMesh(indices, cacheOptimise, true);
  const position = quantizePositions(geometry.positions, budget);

  const doc = new Document();
  doc.setLogger(new Logger(Logger.Verbosity.ERROR));
  const buffer = doc.createBuffer();
  const primitive: Primitive = doc
    .createPrimitive()
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(indices).setBuffer(buffer))
    .setAttribute(
      'POSITION',
      doc
        .createAccessor()
        .setType('VEC3')
        .setArray(reorder(position.array, 3, remap, unique))
        .setNormalized(true)
        .setBuffer(buffer),
    );
  if (geometry.uvs)
    primitive.setAttribute(
      'TEXCOORD_0',
      doc
        .createAccessor()
        .setType('VEC2')
        .setArray(turnV(reorder(geometry.uvs, 2, remap, unique)))
        .setBuffer(buffer),
    );
  if (geometry.normals)
    primitive.setAttribute(
      'NORMAL',
      doc
        .createAccessor()
        .setType('VEC3')
        .setArray(reorder(quantizeNormals(geometry.normals, budget), 3, remap, unique))
        .setNormalized(true)
        .setBuffer(buffer),
    );
  if (geometry.colors)
    primitive.setAttribute(
      'COLOR_0',
      doc
        .createAccessor()
        .setType('VEC4')
        .setArray(reorder(quantizeColors(geometry.colors, budget), 4, remap, unique))
        .setNormalized(true)
        .setBuffer(buffer),
    );
  // OBJLoader shows an untextured OBJ in plain white; glTF's default material would be fully metallic (dark).
  primitive.setMaterial(
    doc.createMaterial('default').setBaseColorFactor([1, 1, 1, 1]).setMetallicFactor(0).setRoughnessFactor(1),
  );
  const mesh = doc.createMesh(name).addPrimitive(primitive);
  const node = doc
    .createNode(name)
    .setMesh(mesh)
    .setTranslation(position.center)
    .setScale([position.extent, position.extent, position.extent]);
  doc.createScene('scene').addChild(node);
  doc.createExtension(KHRMeshQuantization).setRequired(true);
  meshopt(doc);
  return writer.writeBinary(doc);
}

export type GlbOptimization = { readonly kind: 'optimized'; readonly glb: Uint8Array } | { readonly kind: 'unchanged' };

/**
 * A GLB on input is only optimised (R28): its data re-coded with Meshopt, nothing else touched (embedded textures stay
 * byte for byte, KTX2 ones with a plain fallback left out). Already Meshopt-compressed, or not smaller after the
 * re-coding: unchanged, the viewer keeps the original. Unreadable (damaged, Draco or another extension without a decoder
 * here): InvalidModelError.
 */
export async function optimizeGlb(source: Uint8Array): Promise<GlbOptimization> {
  const reader = await io();
  let doc: Document;
  try {
    doc = await reader.readBinary(source);
  } catch (e) {
    throw new InvalidModelError(`GLB cannot be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (
    doc
      .getRoot()
      .listExtensionsUsed()
      .some((e) => MESHOPT_EXTENSIONS.has(e.extensionName))
  )
    return { kind: 'unchanged' };
  for (const texture of doc.getRoot().listTextures()) if (texture.getMimeType() === KTX2_MIME_TYPE) texture.dispose();
  meshopt(doc);
  const glb = await reader.writeBinary(doc);
  return glb.byteLength < source.byteLength ? { kind: 'optimized', glb } : { kind: 'unchanged' };
}
