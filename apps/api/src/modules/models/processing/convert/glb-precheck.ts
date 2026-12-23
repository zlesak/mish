// Pre-check of an uploaded GLB before @gltf-transform/core reads it (DEVCR-M2-12 MAJOR-1, MAJOR-1b). Runs in the
// conversion worker: erasable TypeScript only (see obj-geometry.ts).
//
// gltf-transform allocates typed arrays from what the JSON declares (accessor counts, Meshopt decoded sizes, fallback
// buffers), and it builds the arrays of a sparse accessor from `{ ...accessor, ...sparse.indices }` and
// `{ ...accessor, ...sparse.values }`, so keys in those objects override the accessor's type and component type. All of
// that is ArrayBuffer memory, outside `resourceLimits`. So the pre-check:
//   1. accepts only an ALLOWLIST of keys and value types (glTF 2.0 schema) on every object that drives an allocation:
//      buffers, bufferViews (and their Meshopt extension), accessors, sparse, sparse.indices, sparse.values, images;
//      anything else is refused (INVALID_FILE), so no key can steer the library;
//   2. checks the geometry the library relies on: byteStride 4–252 and a multiple of 4 and at least the element size,
//      every accessor (and each effective sparse indices/values definition) inside its bufferView, every bufferView
//      inside its buffer, buffer 0 inside the BIN chunk;
//   3. computes what the library WILL allocate from the EFFECTIVE definitions, merged exactly like the library merges
//      them (defence in depth: should a library change or an allowlist gap let a key through, the charge follows it);
//      anything it cannot size is refused.
// Duplicate keys need no check: gltf-transform parses the same JSON text with the same JSON.parse (last key wins).
import { BASISU_EXTENSION, isRecodeExtension, writerBytes } from './glb.ts';
import { InvalidModelError } from './obj-geometry.ts';

// Maps, not objects: a type or componentType such as "constructor" must have no size.
const COMPONENT_BYTES: ReadonlyMap<string, number> = new Map(
  Object.entries({ 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }),
);
const SPARSE_INDEX_TYPES = new Set([5121, 5123, 5125]);
const TYPE_COMPONENTS: ReadonlyMap<string, number> = new Map(
  Object.entries({
    SCALAR: 1,
    VEC2: 2,
    VEC3: 3,
    VEC4: 4,
    MAT2: 4,
    MAT3: 9,
    MAT4: 16,
  }),
);
const MESHOPT = ['EXT_meshopt_compression', 'KHR_meshopt_compression'] as const;
const MAX_INT = 2 ** 32;

type Obj = Record<string, unknown>;

const fail = (message: string): never => {
  throw new InvalidModelError(`GLB: ${message}`);
};
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min = 0, max = MAX_INT): v is number =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** Only these keys; `name`, `extras` and `extensions` (checked separately where they matter) are always allowed. */
function allow(o: Obj, what: string, keys: readonly string[]): void {
  for (const key of Object.keys(o))
    if (!keys.includes(key) && key !== 'name' && key !== 'extras' && key !== 'extensions')
      fail(`${what} has a key "${key}" that is not allowed`);
  if (o['extensions'] !== undefined && !isObj(o['extensions'])) fail(`${what}.extensions is not an object`);
}

function list(json: Obj, key: string): Obj[] {
  const value = json[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(isObj)) fail(`${key} is not a list of objects`);
  return value as Obj[];
}

interface BufferViewInfo {
  readonly byteLength: number;
  readonly byteStride: number | undefined;
}

/** More images than this: not re-coded (each is copied on read and on write; a GLB rarely has more than a dozen). */
export const MAX_IMAGES = 64;

/**
 * What to do with an uploaded GLB: re-code it, charging `chargeBytes` (everything gltf-transform will allocate for it,
 * reading and writing), or leave it `unchanged` (served as uploaded, no warning). Throws InvalidModelError for anything
 * outside the allowlist or inconsistent.
 */
export type GlbPlan =
  { readonly kind: 'recode'; readonly chargeBytes: number } | { readonly kind: 'unchanged'; readonly reason: string };

const pad4 = (n: number): number => Math.ceil(n / 4) * 4;

export function planGlb(source: Uint8Array): GlbPlan {
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  if (source.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(16, true) !== 0x4e4f534a)
    fail('not a GLB');
  const jsonLength = view.getUint32(12, true);
  if (20 + jsonLength > source.byteLength) fail('JSON chunk beyond the file');
  // The BIN chunk, if any, follows the JSON chunk.
  let binLength = 0;
  const binAt = 20 + jsonLength;
  if (binAt + 8 <= source.byteLength && view.getUint32(binAt + 4, true) === 0x004e4942) {
    binLength = view.getUint32(binAt, true);
    if (binAt + 8 + binLength > source.byteLength) fail('BIN chunk beyond the file');
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(source.subarray(20, binAt)));
  } catch {
    fail('JSON chunk is not JSON');
  }
  if (!isObj(json)) return fail('JSON chunk is not an object');

  // Extensions (DEVCR-M2-12 round 3b, G2): the library runs an extension's read hooks only for names in
  // extensionsUsed, so the allowlist of that list (and of extensionsRequired) decides what may be re-coded.
  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    const names = json[key];
    if (names === undefined) continue;
    if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) fail(`${key} is not a list of names`);
    const other = (names as string[]).find((name) => !isRecodeExtension(name));
    if (other !== undefined) return { kind: 'unchanged', reason: `extension ${other} is not re-coded` };
  }

  let total = 0;
  /** Σ count × pad4(element) of the accessors the writer re-codes (dense), and of all accessors (output estimate). */
  let writerPadded = 0;
  let outputPadded = 0;

  // ------------------------------------------------------------------------------------------------------ buffers
  const buffers = list(json, 'buffers').map((buffer, i) => {
    allow(buffer, `buffers[${i}]`, ['byteLength']);
    if (!isInt(buffer['byteLength'], 1)) fail(`buffers[${i}].byteLength is invalid`);
    const extensions = (buffer['extensions'] ?? {}) as Obj;
    const fallback = MESHOPT.some((name) => isObj(extensions[name]) && (extensions[name] as Obj)['fallback'] === true);
    for (const name of Object.keys(extensions))
      if (!(MESHOPT as readonly string[]).includes(name)) fail(`buffers[${i}] has the extension ${name}`);
    const byteLength = buffer['byteLength'] as number;
    if (i === 0 && !fallback) {
      // The GLB's own buffer is the BIN chunk (an uploaded GLB never refers to a URI: `uri` is not allowed above).
      if (byteLength > binLength) fail('buffers[0] is larger than the BIN chunk');
    } else if (!fallback) fail(`buffers[${i}] is neither the BIN chunk nor a Meshopt fallback`);
    // A fallback buffer is created at its declared size (and filled by the Meshopt decoder).
    else total += byteLength;
    return byteLength;
  });

  // -------------------------------------------------------------------------------------------------- bufferViews
  const bufferViews: BufferViewInfo[] = list(json, 'bufferViews').map((bv, i) => {
    const what = `bufferViews[${i}]`;
    allow(bv, what, ['buffer', 'byteOffset', 'byteLength', 'byteStride', 'target']);
    const buffer = bv['buffer'];
    if (!isInt(buffer, 0, buffers.length - 1)) fail(`${what}.buffer is invalid`);
    const byteOffset = bv['byteOffset'] ?? 0;
    if (!isInt(byteOffset)) fail(`${what}.byteOffset is invalid`);
    if (!isInt(bv['byteLength'], 1)) fail(`${what}.byteLength is invalid`);
    const byteLength = bv['byteLength'] as number;
    if ((byteOffset as number) + byteLength > buffers[buffer as number]!) fail(`${what} is beyond its buffer`);
    const byteStride = bv['byteStride'];
    if (byteStride !== undefined && (!isInt(byteStride, 4, 252) || (byteStride as number) % 4 !== 0))
      fail(`${what}.byteStride must be 4–252 and a multiple of 4`);
    if (bv['target'] !== undefined && bv['target'] !== 34962 && bv['target'] !== 34963)
      fail(`${what}.target is invalid`);
    const extensions = (bv['extensions'] ?? {}) as Obj;
    for (const name of Object.keys(extensions)) {
      if (!(MESHOPT as readonly string[]).includes(name)) fail(`${what} has the extension ${name}`);
      const m = extensions[name];
      if (!isObj(m)) return fail(`${what}.${name} is not an object`);
      allow(m, `${what}.${name}`, ['buffer', 'byteOffset', 'byteLength', 'byteStride', 'count', 'mode', 'filter']);
      if (!isInt(m['buffer'], 0, buffers.length - 1)) fail(`${what}.${name}.buffer is invalid`);
      const mOffset = m['byteOffset'] ?? 0;
      if (!isInt(mOffset) || !isInt(m['byteLength'], 1)) fail(`${what}.${name} byteOffset/byteLength invalid`);
      if ((mOffset as number) + (m['byteLength'] as number) > buffers[m['buffer'] as number]!)
        fail(`${what}.${name} is beyond its buffer`);
      if (!isInt(m['count'], 1) || !isInt(m['byteStride'], 1, 256)) fail(`${what}.${name} count/byteStride invalid`);
      if (!['ATTRIBUTES', 'TRIANGLES', 'INDICES'].includes(m['mode'] as string)) fail(`${what}.${name}.mode invalid`);
      if (
        m['filter'] !== undefined &&
        !['NONE', 'OCTAHEDRAL', 'QUATERNION', 'EXPONENTIAL', 'COLOR'].includes(m['filter'] as string)
      )
        fail(`${what}.${name}.filter invalid`);
      const decoded = (m['count'] as number) * (m['byteStride'] as number);
      if (decoded !== byteLength) fail(`${what}.${name}: count × byteStride differs from the bufferView length`);
      // The decoder writes `decoded` bytes into a new array.
      total += decoded;
    }
    return { byteLength, byteStride: byteStride as number | undefined };
  });

  // ---------------------------------------------------------------------------------------------------- accessors
  /** One definition as the library will read it (after any merge): its allocation, checked to fit its bufferView. */
  const sized = (def: Obj, what: string): number => {
    const component = COMPONENT_BYTES.get(String(def['componentType']));
    const components = TYPE_COMPONENTS.get(String(def['type']));
    const count = def['count'];
    if (component === undefined || components === undefined || !isInt(count, 1))
      return fail(`${what}: type, componentType or count cannot be sized`);
    const elementBytes = component * components;
    const byteOffset = def['byteOffset'] ?? 0;
    if (!isInt(byteOffset) || (byteOffset as number) % component !== 0) fail(`${what}.byteOffset is invalid`);
    if (def['bufferView'] !== undefined) {
      if (!isInt(def['bufferView'], 0, bufferViews.length - 1)) fail(`${what}.bufferView is invalid`);
      const bv = bufferViews[def['bufferView'] as number]!;
      const stride = bv.byteStride ?? elementBytes;
      if (stride < elementBytes) fail(`${what}: the bufferView's byteStride is smaller than the element`);
      const end = (byteOffset as number) + ((count as number) - 1) * stride + elementBytes;
      if (end > bv.byteLength) fail(`${what} reads beyond its bufferView`);
    }
    // Both library paths (a slice copy or the de-interleaved array) allocate count × element bytes.
    return (count as number) * elementBytes;
  };
  const paddedOf = (def: Obj): number =>
    (def['count'] as number) *
    pad4(COMPONENT_BYTES.get(String(def['componentType']))! * TYPE_COMPONENTS.get(String(def['type']))!);

  for (const [i, accessor] of list(json, 'accessors').entries()) {
    const what = `accessors[${i}]`;
    allow(accessor, what, [
      'bufferView',
      'byteOffset',
      'componentType',
      'normalized',
      'count',
      'type',
      'max',
      'min',
      'sparse',
    ]);
    if (accessor['normalized'] !== undefined && typeof accessor['normalized'] !== 'boolean') fail(`${what}.normalized`);
    for (const key of ['max', 'min'])
      if (accessor[key] !== undefined && (!Array.isArray(accessor[key]) || (accessor[key] as unknown[]).length > 16))
        fail(`${what}.${key} is invalid`);
    if (accessor['extensions'] !== undefined && Object.keys(accessor['extensions'] as Obj).length > 0)
      fail(`${what} has extensions`);
    total += sized(accessor, what);
    const sparse = accessor['sparse'];
    // The writer: a dense accessor goes through Meshopt (× 5 of its padded bytes); a sparse one is written sparse,
    // bounded by its padded size in the output.
    outputPadded += paddedOf(accessor);
    if (sparse === undefined) writerPadded += paddedOf(accessor);
    if (sparse === undefined) continue;
    if (!isObj(sparse)) return fail(`${what}.sparse is not an object`);
    allow(sparse, `${what}.sparse`, ['count', 'indices', 'values']);
    if (!isInt(sparse['count'], 1, accessor['count'] as number)) fail(`${what}.sparse.count is invalid`);
    const indices = sparse['indices'];
    const values = sparse['values'];
    if (!isObj(indices) || !isObj(values)) return fail(`${what}.sparse indices/values missing`);
    allow(indices, `${what}.sparse.indices`, ['bufferView', 'byteOffset', 'componentType']);
    allow(values, `${what}.sparse.values`, ['bufferView', 'byteOffset']);
    if (!SPARSE_INDEX_TYPES.has(indices['componentType'] as number))
      fail(`${what}.sparse.indices.componentType must be 5121, 5123 or 5125`);
    if (indices['bufferView'] === undefined || values['bufferView'] === undefined)
      fail(`${what}.sparse indices/values need a bufferView`);
    // Exactly the library's merges (getSparseArray): the effective definitions are what it allocates.
    total += sized({ ...accessor, ...indices, count: sparse['count'], type: 'SCALAR' }, `${what}.sparse.indices`);
    total += sized({ ...accessor, ...values, count: sparse['count'] }, `${what}.sparse.values`);
  }

  // ------------------------------------------------------------------------------------------------------- images
  // Each image is sliced out of the BIN on read, concatenated into the new BIN on write and copied twice more by
  // writeBinary (× 4, G1). One image per bufferView: images sharing one view would be copied once per image.
  const images = list(json, 'images');
  if (images.length > MAX_IMAGES) return { kind: 'unchanged', reason: `more than ${MAX_IMAGES} images` };
  const imageViews = new Set<number>();
  let imageBytes = 0;
  for (const [i, image] of images.entries()) {
    allow(image, `images[${i}]`, ['bufferView', 'mimeType']);
    if (!isInt(image['bufferView'], 0, bufferViews.length - 1)) fail(`images[${i}] needs a bufferView (no URI)`);
    const index = image['bufferView'] as number;
    if (imageViews.has(index)) fail(`images[${i}] shares its bufferView with another image`);
    imageViews.add(index);
    imageBytes += bufferViews[index]!.byteLength;
  }
  // The re-coded file shows a KTX2 texture from its plain source only (BASISU_EXTENSION): without one, or when the file
  // requires KTX2, it stays as uploaded.
  if (Array.isArray(json['extensionsRequired']) && json['extensionsRequired'].includes(BASISU_EXTENSION))
    return { kind: 'unchanged', reason: 'KTX2 textures are required' };
  for (const [i, texture] of list(json, 'textures').entries()) {
    const extensions = texture['extensions'];
    if (!isObj(extensions) || extensions[BASISU_EXTENSION] === undefined) continue;
    const source = texture['source'];
    const fallback = isInt(source, 0, images.length - 1) ? images[source as number]!['mimeType'] : undefined;
    if (fallback !== 'image/png' && fallback !== 'image/jpeg')
      return { kind: 'unchanged', reason: `textures[${i}] is KTX2 without a PNG or JPEG fallback` };
  }
  return {
    kind: 'recode',
    chargeBytes: total + imageBytes * 4 + writerBytes(writerPadded, outputPadded + imageBytes),
  };
}
