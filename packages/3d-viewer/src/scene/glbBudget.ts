// A memory bound for GLB files before GLTFLoader (and the Meshopt decoder) parse them (DEVCR-M3-3 NIT-1, DEVCR-M3-12
// MAJOR-1). The server re-codes a GLB only within its memory budget; a GLB whose JSON *declares* huge data is left
// `unchanged` and served to viewers as the original. Only some declarations make the browser allocate:
// - an accessor WITHOUT a bufferView: GLTFLoader allocates `count × components` zero-filled elements;
// - a sparse accessor: a full `count × components` output array (a copy of the view, or zeros) plus the sparse
//   indices and values;
// - a bufferView with EXT_meshopt_compression / KHR_meshopt_compression: the decoder allocates `count × byteStride`
//   for the output and the same again inside its wasm memory, BEFORE it can tell the data is invalid.
// A dense accessor over a plain bufferView is a view into the file, bounded by the file itself (150 MB upload limit);
// it is not counted. A file of a few hundred bytes could otherwise take gigabytes in the student's tab; above the bound
// the viewer shows its error state instead of freezing or crashing the page. Images inside the GLB (a PNG
// decompression bomb) are not counted here: a residual risk (threat model T-M3-R7).

const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const MESHOPT = ['EXT_meshopt_compression', 'KHR_meshopt_compression'];

/**
 * Bytes the viewer lets a GLB allocate beyond its own file: 256 MiB. That is the server's conversion heap
 * (MODEL_CONVERSION_MAX_HEAP_MB 256): a model the server converted decodes to less than its worker held, so every
 * converted model fits. On a student's phone a tab is killed somewhere around 1–2 GB, and three uploads the geometry
 * to the GPU as a second copy, so the bound leaves room for both on a modest laptop. Raise it only with a measurement
 * of a real model, never for an unknown file.
 */
export const MAX_GLB_ALLOCATION_BYTES = 256 * 1024 * 1024;

const COMPONENT_BYTES: Readonly<Record<number, number>> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
// A Map, not an object: a type such as "constructor" must count as unknown.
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
/** An element of an unknown type or component type counts as the largest one (MAT4 of floats). */
const WORST_ELEMENT = 16 * 4;
/** A sparse index is at most a 32-bit integer. */
const SPARSE_INDEX_BYTES = 4;

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** The GLB's JSON chunk as an object, or null when the bytes are not a GLB the loader could read anyway. */
function glbJson(data: ArrayBuffer): Obj | null {
  try {
    if (data.byteLength < 20) return null;
    const view = new DataView(data);
    if (view.getUint32(0, true) !== GLB_MAGIC || view.getUint32(16, true) !== CHUNK_JSON) return null;
    const length = view.getUint32(12, true);
    if (20 + length > data.byteLength) return null;
    const json: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, length)));
    return isObj(json) ? json : null;
  } catch {
    return null;
  }
}

const elementBytes = (accessor: Obj): number => {
  const components = TYPE_COMPONENTS.get(String(accessor['type']));
  const bytes = COMPONENT_BYTES[Number(accessor['componentType'])];
  return components !== undefined && bytes !== undefined ? components * bytes : WORST_ELEMENT;
};

/**
 * Bytes the GLB makes the browser allocate on top of its file (see the header): zero-filled and sparse accessors and
 * Meshopt-decoded buffer views (twice: output and wasm memory). A count or stride that is not a non-negative safe
 * integer is `Infinity` (refused); bytes that are not a GLB (or a broken JSON chunk) give 0, so the loader reports the
 * real error.
 */
export function glbAllocationBytes(data: ArrayBuffer): number {
  const json = glbJson(data);
  if (!json) return 0;
  let total = 0;
  const accessors = json['accessors'];
  for (const accessor of Array.isArray(accessors) ? accessors : []) {
    if (!isObj(accessor)) continue;
    const count = accessor['count'];
    if (!isCount(count)) return Number.POSITIVE_INFINITY;
    const sparse = accessor['sparse'];
    if (accessor['bufferView'] === undefined || isObj(sparse)) total += count * elementBytes(accessor);
    if (isObj(sparse)) {
      const sparseCount = sparse['count'];
      if (!isCount(sparseCount)) return Number.POSITIVE_INFINITY;
      total += sparseCount * (elementBytes(accessor) + SPARSE_INDEX_BYTES);
    }
  }
  const bufferViews = json['bufferViews'];
  for (const bufferView of Array.isArray(bufferViews) ? bufferViews : []) {
    if (!isObj(bufferView) || !isObj(bufferView['extensions'])) continue;
    const extensions = bufferView['extensions'];
    for (const name of MESHOPT) {
      const meshopt = extensions[name];
      if (!isObj(meshopt)) continue;
      const count = meshopt['count'];
      const stride = meshopt['byteStride'];
      if (!isCount(count) || !isCount(stride)) return Number.POSITIVE_INFINITY;
      total += 2 * count * stride; // the decoded output and its copy in the decoder's wasm memory
    }
  }
  return total > Number.MAX_SAFE_INTEGER ? Number.POSITIVE_INFINITY : total;
}

/** The GLB would make the browser allocate more than the viewer allows (MAX_GLB_ALLOCATION_BYTES). */
export class ModelTooLargeError extends Error {
  constructor(readonly allocationBytes: number) {
    super(`The model would allocate ${allocationBytes} bytes; the viewer allows at most ${MAX_GLB_ALLOCATION_BYTES}`);
    this.name = 'ModelTooLargeError';
  }
}

/** Throws ModelTooLargeError before a parse (and before the Meshopt decoder) would allocate more than `max` bytes. */
export function assertGlbWithinBudget(data: ArrayBuffer, max = MAX_GLB_ALLOCATION_BYTES): void {
  const bytes = glbAllocationBytes(data);
  if (bytes > max) throw new ModelTooLargeError(bytes);
}
