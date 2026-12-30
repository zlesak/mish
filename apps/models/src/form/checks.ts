// Checks of a file right after it is dropped (#44, #43, board MStavy2 "Kontrola ihned po přetažení"): the teacher learns
// at once what is wrong, before anything is uploaded. Type by CONTENT (@mish/model-files, the same function the server
// runs in `file-check`), never by the name: a `.jpg` that is a PDF is refused. The server checks everything again;
// these checks only save a pointless upload and say how to fix the file.
import {
  decodeText,
  detectFileType,
  duplicateAreaColors,
  extensionOf,
  GLB_JSON_START,
  glbHasNothingToDraw,
  glbJsonLength,
  JpegInspector,
  MAX_CSV_BYTES,
  MAX_FILE_BYTES,
  MAX_GLB_JSON_BYTES,
  ObjInspector,
  parseAreasCsv,
  parseGlbJson,
  refusedGlbCompression,
  similarAreaColors,
  SNIFF_BYTES,
  type CsvLineError,
  type DuplicateColors,
  type FileFinding,
  type RefusedGlbCompression,
  type UploadedFileType,
} from '@mish/model-files';
import { pngBroken } from './png';

/** What the form needs of a picked file (a `File`, or a Blob with a name in tests). */
export interface PickedFile {
  readonly name: string;
  readonly size: number;
  slice(start?: number, end?: number): Blob;
}

export interface LocalCheck {
  /** Type found from the content; null = not a model, texture or areas file. */
  readonly type: UploadedFileType | null;
  /** Problems that keep the file out (it is not uploaded). */
  readonly errors: readonly FileFinding[];
  /** Problems the teacher should know about; the file is still used (#46: asked again before publishing). */
  readonly warnings: readonly FileFinding[];
  /** Areas of a valid CSV (FILE-010). */
  readonly areas?: number;
  /** Textures embedded in a GLB (images of its JSON chunk): a .jpg next to it is a conflict (board MStavy2). */
  readonly embeddedTextures?: number;
  /** Pixel size of a texture, when its header says it. */
  readonly dimensions?: { width: number; height: number };
}

/** Extension → the type its content must have (only for names with one of these extensions). */
const TYPE_OF_EXTENSION: Readonly<Record<string, UploadedFileType>> = {
  glb: 'glb',
  obj: 'obj',
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  csv: 'csv',
};

/** A texture larger than this on either side slows phones down (board MStavy2 "Velké rozlišení zpomalí mobil"). */
export const LARGE_TEXTURE_PX = 8192;
const MB = 1024 * 1024;
/** How long an <img> may take to say whether it draws a picture. */
export const IMAGE_TIMEOUT_MS = 10_000;

const readBytes = async (file: PickedFile, start: number, end: number) =>
  new Uint8Array(await file.slice(start, end).arrayBuffer());

/** Width × height from the header of a PNG (IHDR) or JPEG (first SOF marker within `head`). */
export function imageDimensions(head: Uint8Array, type: 'png' | 'jpeg'): { width: number; height: number } | undefined {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  if (type === 'png') return head.length >= 24 ? { width: view.getUint32(16), height: view.getUint32(20) } : undefined;
  let i = 2;
  while (i + 9 < head.length) {
    if (head[i] !== 0xff) return undefined;
    const marker = head[i + 1]!;
    // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC) carry the frame size.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { height: view.getUint16(i + 5), width: view.getUint16(i + 7) };
    i += 2 + view.getUint16(i + 2);
  }
  return undefined;
}

/** What the JSON chunk of a GLB says; nothing when it cannot be read (or is too large to be worth it). */
export async function glbContent(
  file: PickedFile,
): Promise<{ images: number; compression: RefusedGlbCompression | null; empty?: true }> {
  const length = glbJsonLength(await readBytes(file, 0, GLB_JSON_START), file.size);
  if (length === null || length > MAX_GLB_JSON_BYTES) return { images: 0, compression: null };
  const json = parseGlbJson(await readBytes(file, GLB_JSON_START, GLB_JSON_START + length));
  const images = (json as { images?: unknown } | null)?.images;
  return {
    images: Array.isArray(images) ? images.length : 0,
    compression: refusedGlbCompression(json),
    ...(glbHasNothingToDraw(json) ? { empty: true as const } : {}),
  };
}

/** The server's check of a JPEG's structure, in slices. */
async function jpegFileBroken(file: PickedFile): Promise<boolean> {
  const inspector = new JpegInspector();
  for (let start = 0; start < file.size && !inspector.decided; start += 4 * MB)
    inspector.feed(await readBytes(file, start, start + 4 * MB));
  return inspector.broken();
}

async function inspectObjFile(file: PickedFile): Promise<FileFinding[]> {
  const inspector = new ObjInspector();
  const decoder = new TextDecoder();
  // In slices: a 150 MB OBJ is never decoded whole.
  for (let start = 0; start < file.size; start += 4 * MB)
    inspector.feed(decoder.decode(await readBytes(file, start, start + 4 * MB), { stream: true }));
  inspector.feed(decoder.decode());
  return inspector.finish();
}

/** CSV line errors grouped by code, with their line numbers (FILE-010: the teacher fixes exactly these lines). */
export function csvFindings(errors: readonly CsvLineError[]): FileFinding[] {
  const byCode = new Map<string, number[]>();
  for (const error of errors) byCode.set(error.code, [...(byCode.get(error.code) ?? []), error.line]);
  return [...byCode].map(([code, lines]) => ({
    code,
    severity: 'error' as const,
    params: { lines: lines.slice(0, 10).join(', '), count: lines.length },
  }));
}

/** One finding per colour that several areas have; names cannot contain `;` (the CSV separator). */
function duplicateFindings({ colors, more }: DuplicateColors): FileFinding[] {
  const findings: FileFinding[] = colors.map(({ color, names }) => ({
    code: 'CSV_COLOR_DUPLICATE',
    severity: 'error',
    params: { color, names: names.join('; ') },
  }));
  return more ? [...findings, { code: 'CSV_COLOR_DUPLICATE_MORE', severity: 'error' }] : findings;
}

/** Whether an <img> draws it; no answer in time is not a refusal. */
const drawsAsImage = (blob: Blob) =>
  new Promise<boolean>((resolve) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    const done = (drawn: boolean) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(drawn);
    };
    const timer = setTimeout(() => done(true), IMAGE_TIMEOUT_MS);
    image.onload = () => done(true);
    image.onerror = () => done(false);
    image.src = url;
  });

/**
 * Whether the browser can draw the picture: a sound header says nothing about the data behind it. Only up to
 * LARGE_TEXTURE_PX a side (the decoding bound of the colour check) and where the browser can decode off the page.
 */
async function decodes(
  file: PickedFile,
  type: 'png' | 'jpeg',
  size: { width: number; height: number } | undefined,
): Promise<boolean> {
  if (type === 'jpeg' && (await jpegFileBroken(file))) return false;
  if (typeof createImageBitmap === 'undefined') return true;
  if (type === 'png' && (await pngBroken(file))) return false;
  if (size && Math.max(size.width, size.height) > LARGE_TEXTURE_PX) return true;
  try {
    (await createImageBitmap(file.slice(), { resizeWidth: 1, resizeHeight: 1 })).close();
    return true;
  } catch {
    // Stricter than what is drawn: some JPEGs it refuses are still shown. An <img> "loads" a broken PNG too, so it is
    // asked about JPEG only.
    return type === 'jpeg' && drawsAsImage(file.slice());
  }
}

/** All checks of one picked file. Never throws: an unreadable file is FILE_UNREADABLE. */
export async function checkPickedFile(file: PickedFile): Promise<LocalCheck> {
  const sizeMb = Math.ceil(file.size / MB);
  if (file.size > MAX_FILE_BYTES)
    return {
      type: null,
      errors: [{ code: 'FILE_TOO_LARGE', severity: 'error', params: { sizeMb, maxMb: MAX_FILE_BYTES / MB } }],
      warnings: [],
    };
  try {
    const head = await readBytes(file, 0, SNIFF_BYTES);
    const detection = detectFileType(head, file.size);
    const errors = detection.findings.filter((f) => f.severity === 'error');
    const warnings = detection.findings.filter((f) => f.severity === 'warning');
    const type = detection.type;
    if (type === null || errors.length > 0) return { type, errors, warnings };

    const expected = TYPE_OF_EXTENSION[extensionOf(file.name)];
    if (expected !== undefined && expected !== type)
      return {
        type,
        errors: [{ code: 'FILE_EXTENSION_MISMATCH', severity: 'error', params: { actual: type.toUpperCase() } }],
        warnings,
      };

    switch (type) {
      case 'obj': {
        const findings = await inspectObjFile(file);
        return {
          type,
          errors: findings.filter((f) => f.severity === 'error'),
          warnings: findings.filter((f) => f.severity === 'warning'),
        };
      }
      case 'csv': {
        if (file.size > MAX_CSV_BYTES)
          return {
            type,
            errors: [{ code: 'FILE_TOO_LARGE', severity: 'error', params: { sizeMb, maxMb: MAX_CSV_BYTES / MB } }],
            warnings,
          };
        // The whole file (≤ 1 MiB), decoded strictly like the server does (`decodeText`): a byte that is not UTF-8
        // further in (Czech names saved by Excel as windows-1250) is refused here, not first by the server.
        const text = decodeText(await readBytes(file, 0, file.size));
        if (text === null) return { type, errors: [{ code: 'CSV_ENCODING', severity: 'error' }], warnings };
        const parsed = parseAreasCsv(text);
        if (parsed.errors.length > 0) return { type, errors: csvFindings(parsed.errors), warnings };
        const duplicates = duplicateAreaColors(parsed.areas);
        if (duplicates.colors.length > 0) return { type, errors: duplicateFindings(duplicates), warnings };
        // #43: two colours the viewer cannot tell apart; the comparison with the texture runs once both are here.
        return {
          type,
          errors: [],
          warnings: [...warnings, ...similarAreaColors(parsed.areas)],
          areas: parsed.areas.length,
        };
      }
      case 'glb': {
        const { images, compression, empty } = await glbContent(file);
        if (compression !== null) {
          const params = { compression };
          return { type, errors: [{ code: 'GLB_COMPRESSION_UNSUPPORTED', severity: 'error', params }], warnings };
        }
        if (empty) return { type, errors: [{ code: 'GLB_NO_GEOMETRY', severity: 'error' }], warnings };
        return { type, errors: [], warnings, embeddedTextures: images };
      }
      default: {
        const dimensions = imageDimensions(head, type);
        const large = dimensions && Math.max(dimensions.width, dimensions.height) > LARGE_TEXTURE_PX;
        if (!(await decodes(file, type, dimensions)))
          return { type, errors: [{ code: 'IMAGE_BROKEN', severity: 'error' }], warnings };
        return {
          type,
          errors: [],
          warnings: large
            ? [...warnings, { code: 'TEXTURE_LARGE', severity: 'warning', params: { ...dimensions } }]
            : warnings,
          ...(dimensions ? { dimensions } : {}),
        };
      }
    }
  } catch {
    return { type: null, errors: [{ code: 'FILE_UNREADABLE', severity: 'error' }], warnings: [] };
  }
}
