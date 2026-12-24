// File type by CONTENT (#44, T-B4-05): magic bytes for the binary formats, a text sniff for OBJ and CSV. The file name
// and the browser's Content-Type never decide. The server runs this on the stored file (operation `file-check`), the
// upload form on the picked file, so both agree.
import type { FileFinding, UploadedFileType } from './types.js';

/** How many leading bytes `detectFileType` looks at (enough for any header and a few dozen text lines). */
export const SNIFF_BYTES = 64 * 1024;

const GLB_MAGIC = [0x67, 0x6c, 0x54, 0x46]; // "glTF"
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

const startsWith = (bytes: Uint8Array, magic: readonly number[]) =>
  bytes.length >= magic.length && magic.every((b, i) => bytes[i] === b);

const OBJ_KEYWORDS = new Set([
  'v', 'vt', 'vn', 'vp', 'f', 'l', 'p', 'o', 'g', 's', 'mtllib', 'usemtl', 'cstype', 'deg', 'curv', 'surf', 'parm',
  'end', 'mg', 'bevel', 'c_interp', 'd_interp', 'lod', 'shadow_obj', 'trace_obj', 'ctech', 'stech',
]); // prettier-ignore

/** An areas CSV row (FILE-010): `#rrggbb;name`. Used only to recognise the format; parseAreasCsv validates rows. */
const CSV_ROW = /^\s*#[0-9a-fA-F]{6}\s*;/;

/**
 * Decodes UTF-8 text. `partial`: the bytes are a prefix of the file, so a multi-byte character cut at the end is fine.
 * null = not text (invalid UTF-8 or a NUL byte).
 */
export function decodeText(bytes: Uint8Array, partial = false): string | null {
  if (bytes.includes(0)) return null;
  let end = bytes.length;
  if (partial) {
    // Drop an incomplete trailing sequence: at most 3 continuation bytes after a lead byte.
    for (let i = 1; i <= 3 && i <= bytes.length; i++) {
      const b = bytes[bytes.length - i]!;
      if ((b & 0xc0) === 0x80) continue; // continuation byte
      const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
      if (need > i) end = bytes.length - i;
      break;
    }
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end));
    return text.startsWith('\uFEFF') ? text.slice(1) : text;
  } catch {
    return null;
  }
}

/** Text format of a sample: OBJ when its first statement is an OBJ keyword, CSV when it is an areas row. */
export function classifyText(text: string): 'obj' | 'csv' | null {
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    if (CSV_ROW.test(line)) return 'csv';
    if (line.startsWith('#')) continue; // OBJ comment
    const keyword = line.split(/\s+/, 1)[0]!;
    return OBJ_KEYWORDS.has(keyword) ? 'obj' : null;
  }
  return null;
}

/**
 * Bytes that are not UTF-8 but begin like an areas CSV (what a Czech Excel saves as "CSV", in Windows-1250). Only the
 * ASCII start of the first line is looked at, so no encoding is assumed; nothing of the content is taken over.
 */
function isCsvInAnotherEncoding(head: Uint8Array): boolean {
  if (head.includes(0)) return false;
  return classifyText(new TextDecoder('latin1').decode(head).replace(/^\u00ef\u00bb\u00bf/, '')) === 'csv';
}

export interface Detection {
  readonly type: UploadedFileType | null;
  readonly findings: readonly FileFinding[];
}

/**
 * Type of a file from its first bytes (at least `SNIFF_BYTES` or the whole file) and its size. An empty file, a
 * truncated GLB header or a GLB whose declared length differs from the size is an error (#44 "prázdný/poškozený
 * soubor"); an unknown format is `type: null` with FILE_TYPE_UNKNOWN.
 */
export function detectFileType(head: Uint8Array, size: number): Detection {
  if (size === 0) return { type: null, findings: [{ code: 'FILE_EMPTY', severity: 'error' }] };
  if (startsWith(head, GLB_MAGIC)) {
    if (head.length < 12) return { type: 'glb', findings: [{ code: 'FILE_CORRUPTED', severity: 'error' }] };
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const version = view.getUint32(4, true);
    const length = view.getUint32(8, true);
    if (version !== 2 || length !== size)
      return { type: 'glb', findings: [{ code: 'FILE_CORRUPTED', severity: 'error' }] };
    return { type: 'glb', findings: [] };
  }
  if (startsWith(head, PNG_MAGIC)) {
    // The first chunk must be IHDR (bytes 12..15).
    const ihdr = head.length >= 16 && String.fromCharCode(...head.subarray(12, 16)) === 'IHDR';
    return { type: 'png', findings: ihdr ? [] : [{ code: 'FILE_CORRUPTED', severity: 'error' }] };
  }
  if (startsWith(head, JPEG_MAGIC)) {
    return { type: 'jpeg', findings: size < 4 ? [{ code: 'FILE_CORRUPTED', severity: 'error' }] : [] };
  }
  const text = decodeText(head, head.length < size);
  if (text === null && isCsvInAnotherEncoding(head))
    return { type: 'csv', findings: [{ code: 'CSV_ENCODING', severity: 'error' }] };
  const kind = text === null ? null : classifyText(text);
  if (kind === null) return { type: null, findings: [{ code: 'FILE_TYPE_UNKNOWN', severity: 'error' }] };
  return { type: kind, findings: [] };
}

/** File types each role of the tree accepts (FILE-013: model GLB/OBJ, textures and background JPEG/PNG, areas CSV). */
export const TYPES_FOR_ROLE = {
  MODEL: ['glb', 'obj'],
  MAIN_TEXTURE: ['jpeg', 'png'],
  OTHER_TEXTURE: ['jpeg', 'png'],
  CSV_FILE: ['csv'],
  BACKGROUND_IMAGE: ['jpeg', 'png'],
} as const satisfies Record<string, readonly UploadedFileType[]>;
