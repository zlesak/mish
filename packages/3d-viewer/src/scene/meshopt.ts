import type { MeshoptDecoder } from 'meshoptimizer/decoder';

/** glTF extension of Meshopt-compressed geometry (R28: models are converted OBJ → GLB + Meshopt, M2-12). */
export const MESHOPT_EXTENSION = 'EXT_meshopt_compression';
/**
 * Both names of the extension: `EXT_` and the ratified `KHR_meshopt_compression`, which GLTFLoader decodes with the
 * same decoder (DEVCR-M2-6 F3) – whichever the conversion tool writes.
 */
export const MESHOPT_EXTENSIONS: ReadonlySet<string> = new Set([MESHOPT_EXTENSION, 'KHR_meshopt_compression']);

/** The GLB or .gltf needs the Meshopt decoder. */
export const needsMeshoptDecoder = (data: ArrayBuffer): boolean =>
  gltfExtensionsUsed(data).some((extension) => MESHOPT_EXTENSIONS.has(extension));

export type MeshoptDecoderModule = typeof MeshoptDecoder;
/** Loads the decoder; replaceable in tests (a failing load, e.g. blocked by CSP, must end in the error state). */
export type MeshoptDecoderLoader = () => Promise<MeshoptDecoderModule>;

const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a; // 'JSON'

/**
 * `extensionsUsed` of a GLB or a .gltf (JSON) without parsing the whole file: only the JSON chunk is decoded. Anything
 * that is not glTF, or a broken header, gives `[]` – the loader then reports the real error.
 */
export function gltfExtensionsUsed(data: ArrayBuffer): string[] {
  try {
    const view = new DataView(data);
    let json: string;
    if (data.byteLength >= 20 && view.getUint32(0, true) === GLB_MAGIC) {
      const length = view.getUint32(12, true);
      if (view.getUint32(16, true) !== CHUNK_JSON || 20 + length > data.byteLength) return [];
      json = new TextDecoder().decode(new Uint8Array(data, 20, length));
    } else {
      json = new TextDecoder().decode(data);
    }
    const used = (JSON.parse(json) as { extensionsUsed?: unknown }).extensionsUsed;
    return Array.isArray(used) ? used.filter((e): e is string => typeof e === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * A loader of the Meshopt decoder (`meshoptimizer/decoder`, MIT, ~7 kB gzip with its wasm; the same build three ships
 * in `three/addons/libs`), loaded on demand as its own chunk. It does not use three, so it is an ordinary dependency of
 * the viewer and not a three addon that MF-01 keeps inside the shared viewer chunk. Loaded on demand because it
 * compiles WebAssembly when the module is evaluated, which the page CSP allows only once Meshopt models are served
 * (M2-12 adds `'wasm-unsafe-eval'`); a scene with a plain GLB or OBJ never loads it.
 *
 * Retry (DEVCR-M2-6 N1): a chunk that failed to *download* is imported again by the next call, so "Zkusit znovu" can
 * succeed. A decoder whose wasm the CSP *blocked* cannot: the browser keeps the evaluated module with its rejected
 * `ready`, so every retry fails the same way until the page is reloaded with a CSP that allows it. A success is kept.
 */
export function createMeshoptDecoderLoader(
  importDecoder: () => Promise<{ MeshoptDecoder: MeshoptDecoderModule }> = () => import('meshoptimizer/decoder'),
): MeshoptDecoderLoader {
  let pending: Promise<MeshoptDecoderModule> | null = null;
  return () => {
    pending ??= importDecoder()
      .then(async ({ MeshoptDecoder: decoder }) => {
        // Compiling the wasm can fail (CSP without 'wasm-unsafe-eval'): `ready` then rejects.
        await decoder.ready;
        return decoder;
      })
      .catch((error: unknown) => {
        pending = null;
        throw error;
      });
    return pending;
  };
}

/** The viewer's one decoder loader. */
export const loadMeshoptDecoder: MeshoptDecoderLoader = createMeshoptDecoderLoader();
