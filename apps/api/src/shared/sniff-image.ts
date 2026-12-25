/**
 * Image type and dimensions from the file's own bytes (FILE-023, FILE-024, ADR 0007 R58, S2): magic bytes, never the
 * file name or the client's Content-Type, and the dimensions from the header before anything decodes pixels, so a
 * "decompression bomb" (a small file that declares 60000 × 60000) is refused after reading a few bytes.
 *
 * Bounds (hostile input): the input is a Buffer of at most the upload limit (5 MB for a chapter image, less elsewhere; checked by the caller); every loop
 * advances by at least two bytes and never reads past the buffer, so the cost is linear in its length at worst and
 * independent of what the header declares.
 */

export type RasterType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

/** The largest width and height accepted (FILE-024). */
export const MAX_IMAGE_DIMENSION = 8192;

export type SniffResult =
  | { readonly ok: true; readonly type: RasterType; readonly width: number; readonly height: number }
  | { readonly ok: false; readonly code: 'IMAGE_INVALID'; readonly reason: string }
  | { readonly ok: false; readonly code: 'IMAGE_TOO_LARGE'; readonly width: number; readonly height: number };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const invalid = (reason: string): SniffResult => ({ ok: false, code: 'IMAGE_INVALID', reason });

function sized(type: RasterType, width: number, height: number): SniffResult {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return invalid('dimensions');
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION)
    return { ok: false, code: 'IMAGE_TOO_LARGE', width, height };
  return { ok: true, type, width, height };
}

function png(buf: Buffer): SniffResult {
  // The first chunk must be IHDR with 13 bytes of data (PNG spec 11.2.2).
  if (buf.length < 33) return invalid('truncated');
  if (buf.readUInt32BE(8) !== 13 || buf.toString('latin1', 12, 16) !== 'IHDR') return invalid('png-ihdr');
  return sized('image/png', buf.readUInt32BE(16), buf.readUInt32BE(20));
}

/** Start-of-frame markers carry the dimensions (all SOFn except DHT C4, JPG C8 and DAC CC). */
const isSof = (m: number) => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

function jpeg(buf: Buffer): SniffResult {
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return invalid('jpeg-marker');
    // Fill bytes (0xFF repeated) before a marker are allowed.
    while (i < buf.length && buf[i] === 0xff) i++;
    if (i >= buf.length) break;
    const marker = buf[i]!;
    i++;
    // Standalone markers have no length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return invalid('jpeg-no-frame'); // EOI or scan data before any frame
    if (i + 2 > buf.length) break;
    const length = buf.readUInt16BE(i);
    if (length < 2) return invalid('jpeg-length');
    if (isSof(marker)) {
      if (i + 7 > buf.length) break;
      return sized('image/jpeg', buf.readUInt16BE(i + 5), buf.readUInt16BE(i + 3));
    }
    i += length;
  }
  return invalid('truncated');
}

function webp(buf: Buffer): SniffResult {
  if (buf.length < 30) return invalid('truncated');
  const chunk = buf.toString('latin1', 12, 16);
  if (chunk === 'VP8X') {
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return sized('image/webp', width, height);
  }
  if (chunk === 'VP8L') {
    if (buf[20] !== 0x2f) return invalid('webp-vp8l');
    const bits = buf.readUInt32LE(21);
    return sized('image/webp', 1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
  }
  if (chunk === 'VP8 ') {
    // Frame tag (3 bytes) then the start code 9D 01 2A, then 14-bit width and height (RFC 6386 9.1).
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return invalid('webp-vp8');
    return sized('image/webp', buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff);
  }
  return invalid('webp-chunk');
}

function gif(buf: Buffer): SniffResult {
  if (buf.length < 10) return invalid('truncated');
  return sized('image/gif', buf.readUInt16LE(6), buf.readUInt16LE(8));
}

/**
 * The type by content and the dimensions from the header. `allowGif`: GIF only from the Moodle import
 * (main's decision Q1, V11-5); an upload accepts PNG, JPEG and WebP only.
 */
export function sniffImage(buf: Buffer, options: { allowGif?: boolean } = {}): SniffResult {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) return png(buf);
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return jpeg(buf);
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP')
    return webp(buf);
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.toString('latin1', 0, 6)))
    return options.allowGif ? gif(buf) : invalid('type');
  return invalid('type');
}
