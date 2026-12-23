// What keeps the viewer from showing a GLB (#605). Read from the JSON chunk alone, for the upload check and the form.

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
