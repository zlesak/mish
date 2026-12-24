// What keeps the viewer from showing a GLB (#605, #721). Read from the JSON chunk alone, for the upload check and the
// form.

/**
 * The glTF extensions the viewer's loader fails on, as it has neither the Draco nor the KTX2 loader: Draco as soon as a
 * file uses it, KTX2 textures when the file requires them – or when a material's KTX2 texture has no other image to
 * show (hasKtx2OnlyTexture). Everything else loads, an unknown required extension with a warning only. A test of
 * @mish/3d-viewer proves this with the viewer's loader.
 */
export const REFUSED_GLB_EXTENSIONS = {
  KHR_draco_mesh_compression: { compression: 'DRACO', when: ['extensionsUsed', 'extensionsRequired'] },
  KHR_texture_basisu: { compression: 'KTX2', when: ['extensionsRequired'] },
} as const;

/** The `compression` parameter of the refusal. */
export type RefusedGlbCompression = 'DRACO' | 'KTX2' | 'DRACO_AND_KTX2';

/** A longer JSON chunk is not read: parsing it would cost too much memory. Such a file is left to the viewer. */
export const MAX_GLB_JSON_BYTES = 4 * 1024 * 1024;
/** Bytes of the GLB header and the header of its first chunk; the JSON starts here. */
export const GLB_JSON_START = 20;

/**
 * Length of the JSON chunk as the first 20 bytes of a GLB of `size` bytes declare it; null when there is none (another
 * first chunk, an empty one, or a length beyond the file). The caller reads it only up to MAX_GLB_JSON_BYTES.
 */
export function glbJsonLength(head: Uint8Array, size: number): number | null {
  if (head.length < GLB_JSON_START) return null;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (view.getUint32(16, true) !== 0x4e4f534a) return null; // "JSON"
  const length = view.getUint32(12, true);
  return length > 0 && GLB_JSON_START + length <= size ? length : null;
}

/** The JSON chunk parsed; null when it cannot be. */
export function parseGlbJson(chunk: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(chunk));
  } catch {
    return null;
  }
}

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * Indexes of the textures the materials use: every `…Texture` entry, those of material extensions too. Walked with a
 * list of its own, as a hostile file may nest deeper than the call stack.
 */
function materialTextures(materials: unknown): Set<unknown> {
  const used = new Set<unknown>();
  const open = [...asList(materials)];
  while (open.length > 0) {
    for (const [key, value] of Object.entries(asObject(open.pop()))) {
      if (key.endsWith('Texture')) used.add(asObject(value)['index']);
      open.push(value);
    }
  }
  return used;
}

/**
 * Whether a material uses a KTX2 texture the viewer has nothing else for: no `source` among the images and no WebP or
 * AVIF one. Its loader fails on the whole file then, also when KTX2 is not required.
 */
function hasKtx2OnlyTexture(json: unknown): boolean {
  const { textures, images, materials } = asObject(json);
  const used = materialTextures(materials);
  const count = asList(images).length;
  return asList(textures).some((texture, index) => {
    const { source, extensions } = asObject(texture);
    const { KHR_texture_basisu: ktx2, EXT_texture_webp: webp, EXT_texture_avif: avif } = asObject(extensions);
    if (!used.has(index) || ktx2 === undefined || webp !== undefined || avif !== undefined) return false;
    return !(Number.isInteger(source) && (source as number) >= 0 && (source as number) < count);
  });
}

/** Why the viewer cannot show the model with this (parsed) JSON chunk; null when it can. */
export function refusedGlbCompression(json: unknown): RefusedGlbCompression | null {
  const found = Object.entries(REFUSED_GLB_EXTENSIONS)
    .filter(
      ([name, { when }]) =>
        when.some((key) => asList(asObject(json)[key]).includes(name)) ||
        (name === 'KHR_texture_basisu' && hasKtx2OnlyTexture(json)),
    )
    .map(([, { compression }]) => compression);
  return found.length > 1 ? 'DRACO_AND_KTX2' : (found[0] ?? null);
}

/**
 * The object an index names in a list of the file: only a whole number from 0 is an index. Anything else would still
 * read something from the list (`[0]`, `"0"`, `"__proto__"`) and would not be known as the same place twice.
 */
function entryAt(list: readonly unknown[], index: unknown): Json | null {
  if (!Number.isInteger(index) || (index as number) < 0) return null;
  const entry = list[index as number];
  return typeof entry === 'object' && entry !== null ? (entry as Json) : null;
}

/** A mesh the loader fails on, one that shows something, or one with nothing to show. */
type MeshKind = 'broken' | 'drawn' | 'empty';

function meshKind(mesh: Json | null, accessors: readonly unknown[]): MeshKind {
  if (mesh === null) return 'broken';
  let kind: MeshKind = 'empty';
  for (const primitive of asList(mesh['primitives'])) {
    const { attributes, indices } = asObject(primitive);
    if (indices !== undefined && entryAt(accessors, indices) === null) return 'broken';
    const named = asObject(attributes);
    if (!Object.values(named).every((index) => entryAt(accessors, index) !== null)) return 'broken';
    if (named['POSITION'] !== undefined) kind = 'drawn';
  }
  return kind;
}

/**
 * Whether the viewer has nothing to draw from this (parsed) JSON chunk: the scene it shows (`scene`, else the first)
 * has no mesh with positions, or some scene names a node, a mesh or an accessor that does not exist, which fails the
 * whole load. False when the chunk is not an object, as nothing can be told then. Each node and mesh is looked at once,
 * so the work grows with the size of the chunk only.
 */
export function glbHasNothingToDraw(json: unknown): boolean {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return false;
  const root = json as Json;
  const scenes = asList(root['scenes']);
  const nodes = asList(root['nodes']);
  const meshes = asList(root['meshes']);
  const accessors = asList(root['accessors']);
  const shown = entryAt(scenes, root['scene'] ?? 0);
  if (shown === null) return true;
  const kinds = new Map<unknown, MeshKind>();
  /** Nodes put on the list, each once: the list never grows over their number. */
  const listed = new Set<unknown>();
  const open: Json[] = [];
  /** Lists the nodes named; false when one does not exist. */
  const list = (indices: unknown): boolean =>
    asList(indices).every((index) => {
      if (listed.has(index)) return true;
      const node = entryAt(nodes, index);
      if (node === null) return false;
      listed.add(index);
      open.push(node);
      return true;
    });
  let drawn = false;
  // The shown scene first: what it reaches counts as drawn.
  for (const [at, scene] of [shown, ...scenes].entries()) {
    if (!list(asObject(scene)['nodes'])) return true;
    for (let node = open.pop(); node !== undefined; node = open.pop()) {
      const { mesh, children } = node;
      if (!list(children)) return true;
      if (mesh === undefined) continue;
      let kind = kinds.get(mesh);
      if (kind === undefined) kinds.set(mesh, (kind = meshKind(entryAt(meshes, mesh), accessors)));
      if (kind === 'broken') return true;
      if (kind === 'drawn' && at === 0) drawn = true;
    }
  }
  return !drawn;
}
