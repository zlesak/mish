// What keeps the viewer from showing a GLB (#605). Read from the JSON chunk alone, for the upload check and the form.

/**
 * The glTF extensions the viewer's loader fails on, as it has neither the Draco nor the KTX2 loader: Draco as soon as a
 * file uses it, KTX2 textures when the file requires them. Everything else loads, an unknown required extension with a
 * warning only. A test of @mish/3d-viewer proves both with the viewer's loader.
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

/** Why the viewer cannot show the model with this (parsed) JSON chunk; null when it can. */
export function refusedGlbCompression(json: unknown): RefusedGlbCompression | null {
  const found = Object.entries(REFUSED_GLB_EXTENSIONS)
    .filter(([name, { when }]) =>
      when.some((key) => {
        const names = (json as Record<string, unknown> | null)?.[key];
        return Array.isArray(names) && names.includes(name);
      }),
    )
    .map(([, { compression }]) => compression);
  return found.length > 1 ? 'DRACO_AND_KTX2' : (found[0] ?? null);
}
