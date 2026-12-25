import { crc32 } from 'node:zlib';
import type { RasterType } from './sniff-image';

/**
 * Removes metadata from a stored picture: chapter images, model pictures (FILE-025, T-M2-R10, ADR 0007 R58, S3) without decoding pixels: the
 * browser re-encodes before upload, but the server does not rely on it (API clients). Pure TypeScript, no dependency.
 *
 * - JPEG: APP1–APP15 except the ICC profile (APP2 `ICC_PROFILE`) and Adobe (APP14 `Adobe`), and comments (COM), also
 *   between the scans of a progressive file; APP0 only as the bare JFIF header (no thumbnail); nothing after EOI.
 * - PNG: `tEXt`, `zTXt`, `iTXt`, `eXIf`, `tIME` and every other ancillary chunk not needed to render; nothing after
 *   IEND.
 * - WebP: every chunk not needed to show the picture, still or animated (`EXIF`, `XMP ` and unknown ones, also inside
 *   an animation frame), the EXIF and XMP flags of VP8X cleared, the RIFF size rewritten; nothing after the RIFF.
 * - GIF (import only): unchanged.
 *
 * The pixel data (scans, IDAT, VP8/VP8L) is copied byte for byte. Input is the sniffed buffer (≤ 5 MB); every loop
 * advances by at least one byte, so the cost is linear. A structure that does not parse throws `MalformedImageError`
 * (the caller answers IMAGE_INVALID) instead of storing something half-cleaned.
 */
export class MalformedImageError extends Error {
  constructor(reason: string) {
    super(`malformed image: ${reason}`);
    this.name = 'MalformedImageError';
  }
}

// ------------------------------------------------------------------------------------------------- orientation

/**
 * The EXIF orientation (DEVCR-V11-5 MAJOR-4): browsers rotate an <img> by it (`image-orientation: from-image`), so a
 * phone photo stored with landscape pixels and Orientation 6 must keep that one tag, or it is shown sideways. It is
 * the only tag kept, in a minimal TIFF block of its own; location and everything else go (FILE-025).
 *
 * Reads IFD0 of a TIFF block only, at most MAX_IFD_ENTRIES entries, every offset checked; anything malformed is 1.
 */
const MAX_IFD_ENTRIES = 256;
const ORIENTATION_TAG = 0x0112;

export function tiffOrientation(tiff: Buffer): number {
  if (tiff.length < 8) return 1;
  const order = tiff.toString('latin1', 0, 2);
  const le = order === 'II';
  if (!le && order !== 'MM') return 1;
  const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  if (u16(2) !== 42) return 1;
  const ifd = u32(4);
  if (ifd < 8 || ifd + 2 > tiff.length) return 1;
  const count = u16(ifd);
  if (count > MAX_IFD_ENTRIES) return 1;
  for (let n = 0; n < count; n++) {
    const entry = ifd + 2 + n * 12;
    if (entry + 12 > tiff.length) return 1;
    if (u16(entry) !== ORIENTATION_TAG) continue;
    if (u16(entry + 2) !== 3 || u32(entry + 4) !== 1) return 1; // SHORT, one value
    const value = u16(entry + 8);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

/** A TIFF block (big endian) whose IFD0 holds only the orientation: 26 bytes. */
export function minimalTiff(orientation: number): Buffer {
  const b = Buffer.alloc(26);
  b.write('MM', 0, 'latin1');
  b.writeUInt16BE(42, 2);
  b.writeUInt32BE(8, 4);
  b.writeUInt16BE(1, 8);
  b.writeUInt16BE(ORIENTATION_TAG, 10);
  b.writeUInt16BE(3, 12);
  b.writeUInt32BE(1, 14);
  b.writeUInt16BE(orientation, 18);
  // bytes 20–21: padding of the value field; 22–25: no next IFD
  return b;
}

const EXIF_HEADER = Buffer.from('Exif\0\0', 'latin1');
/** A TIFF block, with or without the `Exif\0\0` prefix some WebP writers put in front. */
const unprefixed = (data: Buffer) => (data.subarray(0, 6).equals(EXIF_HEADER) ? data.subarray(6) : data);

function pngChunkOf(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** The orientation an image declares (1 = as stored, or none); bounded walks like `sniffImage`. */
export function exifOrientation(type: RasterType, buf: Buffer): number {
  try {
    if (type === 'image/jpeg') {
      let i = 2;
      while (i + 4 <= buf.length && buf[i] === 0xff) {
        while (i < buf.length && buf[i] === 0xff) i++;
        const marker = buf[i]!;
        i++;
        if (marker === 0xda || marker === 0xd9) return 1;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (i + 2 > buf.length) return 1;
        const end = i + buf.readUInt16BE(i);
        if (end > buf.length || end < i + 2) return 1;
        const data = buf.subarray(i + 2, end);
        if (marker === 0xe1 && data.subarray(0, 6).equals(EXIF_HEADER)) return tiffOrientation(data.subarray(6));
        i = end;
      }
      return 1;
    }
    if (type === 'image/png') {
      let i = 8;
      while (i + 12 <= buf.length) {
        const end = i + 12 + buf.readUInt32BE(i);
        if (end > buf.length) return 1;
        const chunk = buf.toString('latin1', i + 4, i + 8);
        if (chunk === 'eXIf') return tiffOrientation(buf.subarray(i + 8, end - 4));
        if (chunk === 'IDAT' || chunk === 'IEND') return 1;
        i = end;
      }
      return 1;
    }
    if (type === 'image/webp') {
      const riffEnd = Math.min(buf.length, 8 + buf.readUInt32LE(4));
      let i = 12;
      while (i + 8 <= riffEnd) {
        const size = buf.readUInt32LE(i + 4);
        const end = i + 8 + size;
        if (end > riffEnd) return 1;
        if (buf.toString('latin1', i, i + 4) === 'EXIF') return tiffOrientation(unprefixed(buf.subarray(i + 8, end)));
        i = end + (size & 1);
      }
      return 1;
    }
  } catch {
    return 1; // a read past a short buffer: no usable orientation
  }
  return 1;
}

/**
 * Ancillary PNG chunks kept: the ones that change how the pixels look (transparency, colour, gamma, density) and
 * APNG's frames. Every other ancillary chunk (lowercase first letter) goes: text, EXIF and time (FILE-025), but also
 * unknown and private ones such as C2PA `caBX` (DEVCR-V11-5 NIT-6). Critical chunks (uppercase) all stay.
 */
const PNG_KEEP_ANCILLARY = new Set([
  'tRNS',
  'cHRM',
  'gAMA',
  'iCCP',
  'sBIT',
  'sRGB',
  'cICP',
  'mDCV',
  'cLLI',
  'bKGD',
  'hIST',
  'pHYs',
  'sPLT',
  'acTL',
  'fcTL',
  'fdAT',
]);
const isAncillary = (type: string) => type.charCodeAt(0) >= 0x61; // lowercase first letter (PNG spec 5.4)

function stripPng(buf: Buffer): Buffer {
  const parts: Buffer[] = [buf.subarray(0, 8)];
  let exifKept = false;
  let i = 8;
  while (i + 12 <= buf.length) {
    const length = buf.readUInt32BE(i);
    const end = i + 12 + length;
    if (end > buf.length) throw new MalformedImageError('png-chunk');
    const type = buf.toString('latin1', i + 4, i + 8);
    if (type === 'eXIf') {
      // MAJOR-4: only the orientation, in a minimal block of its own (none when it is 1).
      const orientation = tiffOrientation(buf.subarray(i + 8, end - 4));
      if (orientation !== 1 && !exifKept) parts.push(pngChunkOf('eXIf', minimalTiff(orientation)));
      exifKept = true;
    } else if (!isAncillary(type) || PNG_KEEP_ANCILLARY.has(type)) parts.push(buf.subarray(i, end));
    i = end;
    if (type === 'IEND') return Buffer.concat(parts);
  }
  throw new MalformedImageError('png-iend');
}

/** APPn segments kept: the colour profile (APP2 `ICC_PROFILE\0`) and Adobe's colour transform (APP14 `Adobe`). */
function keepApp(marker: number, data: Buffer): boolean {
  if (marker === 0xe2) return data.toString('latin1', 0, 12) === 'ICC_PROFILE\0';
  if (marker === 0xee) return data.toString('latin1', 0, 5) === 'Adobe';
  return false;
}

function stripJpeg(buf: Buffer): Buffer {
  const parts: Buffer[] = [buf.subarray(0, 2)];
  let i = 2;
  let inScan = false;
  let jfifKept = false;
  let exifKept = false;
  while (i < buf.length) {
    if (inScan) {
      // Entropy-coded data: copy up to the next marker that is not a stuffed 0xFF00, a restart marker or fill.
      const start = i;
      while (i + 1 < buf.length) {
        if (buf[i] === 0xff) {
          const next = buf[i + 1]!;
          if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) break;
        }
        i++;
      }
      if (i + 1 >= buf.length) throw new MalformedImageError('jpeg-eoi');
      parts.push(buf.subarray(start, i));
      inScan = false;
      continue;
    }
    if (buf[i] !== 0xff) throw new MalformedImageError('jpeg-marker');
    while (i < buf.length && buf[i] === 0xff) i++;
    if (i >= buf.length) throw new MalformedImageError('jpeg-eoi');
    const marker = buf[i]!;
    i++;
    if (marker === 0xd9) {
      parts.push(Buffer.from([0xff, 0xd9]));
      return Buffer.concat(parts); // anything after EOI (a polyglot's payload) is dropped
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      parts.push(Buffer.from([0xff, marker]));
      continue;
    }
    if (i + 2 > buf.length) throw new MalformedImageError('jpeg-length');
    const length = buf.readUInt16BE(i);
    const end = i + length;
    if (length < 2 || end > buf.length) throw new MalformedImageError('jpeg-length');
    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (marker === 0xe0) {
      // APP0: only the JFIF header itself (version, density) is kept, rewritten without its thumbnail and anything
      // after it; a JFXX extension or another APP0 goes (DEVCR-V11-5 NIT-6).
      const data = buf.subarray(i + 2, end);
      if (!jfifKept && data.length >= 14 && data.toString('latin1', 0, 5) === 'JFIF\0') {
        jfifKept = true;
        parts.push(Buffer.from([0xff, 0xe0, 0x00, 0x10]), data.subarray(0, 12), Buffer.from([0, 0]));
      }
      i = end;
      continue;
    }
    if (marker === 0xe1 && buf.subarray(i + 2, i + 8).equals(EXIF_HEADER)) {
      // MAJOR-4: the first Exif APP1 becomes a minimal one with only the orientation (none when it is 1).
      const orientation = tiffOrientation(buf.subarray(i + 8, end));
      if (orientation !== 1 && !exifKept) {
        const data = Buffer.concat([EXIF_HEADER, minimalTiff(orientation)]);
        const head = Buffer.from([0xff, 0xe1, 0, 0]);
        head.writeUInt16BE(data.length + 2, 2);
        parts.push(head, data);
      }
      exifKept = true;
      i = end;
      continue;
    }
    const drop = marker === 0xfe || (isApp && !keepApp(marker, buf.subarray(i + 2, end)));
    if (!drop) parts.push(buf.subarray(i - 2, end));
    i = end;
    if (marker === 0xda) inScan = true;
  }
  throw new MalformedImageError('jpeg-eoi');
}

/** The WebP chunks that make the picture: everything else goes, as with a PNG's ancillary chunks. */
const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
const WEBP_FRAME_KEEP = new Set(['VP8 ', 'VP8L', 'ALPH']);
/** The frame's position, size, duration and flags, ahead of its own chunks. */
const ANMF_HEADER_BYTES = 16;

/**
 * An animation frame holds chunks of its own: only its picture data is kept. What does not parse as a chunk is dropped
 * with the rest, so nothing is refused that was not refused before.
 */
function stripAnmf(chunk: Buffer, size: number): Buffer {
  const data = chunk.subarray(8, 8 + size);
  if (data.length < ANMF_HEADER_BYTES) return chunk;
  const parts: Buffer[] = [data.subarray(0, ANMF_HEADER_BYTES)];
  for (let i = ANMF_HEADER_BYTES; i + 8 <= data.length;) {
    const length = data.readUInt32LE(i + 4);
    const end = i + 8 + length + (length & 1);
    if (i + 8 + length > data.length) break;
    if (WEBP_FRAME_KEEP.has(data.toString('latin1', i, i + 4))) {
      parts.push(data.subarray(i, i + 8 + length), Buffer.alloc(length & 1));
    }
    i = end;
  }
  const body = Buffer.concat(parts); // the header and padded chunks: even, no padding
  const head = Buffer.alloc(8);
  head.write('ANMF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

function stripWebp(buf: Buffer): Buffer {
  const riffEnd = 8 + buf.readUInt32LE(4);
  if (riffEnd > buf.length || riffEnd < 12) throw new MalformedImageError('webp-riff');
  // MAJOR-4: a non-trivial orientation stays as a minimal EXIF chunk, with its VP8X flag.
  const orientation = exifOrientation('image/webp', buf);
  const chunks: Buffer[] = [];
  let i = 12;
  while (i < riffEnd) {
    if (i + 8 > riffEnd) throw new MalformedImageError('webp-chunk');
    const type = buf.toString('latin1', i, i + 4);
    const size = buf.readUInt32LE(i + 4);
    const end = i + 8 + size + (size & 1); // chunks are padded to an even size
    if (end > riffEnd) throw new MalformedImageError('webp-chunk');
    if (type === 'EXIF' && orientation !== 1) {
      const tiff = minimalTiff(orientation); // 26 bytes: even, no padding
      const head = Buffer.alloc(8);
      head.write('EXIF', 0, 'latin1');
      head.writeUInt32LE(tiff.length, 4);
      chunks.push(head, tiff);
    } else if (type === 'ANMF') chunks.push(stripAnmf(buf.subarray(i, end), size));
    else if (WEBP_KEEP.has(type)) {
      const chunk = Buffer.from(buf.subarray(i, end)); // a copy: the VP8X flags are changed below
      if (type === 'VP8X' && size >= 1) {
        chunk[8] = chunk[8]! & ~(VP8X_EXIF | VP8X_XMP);
        if (orientation !== 1) chunk[8] = chunk[8]! | VP8X_EXIF;
      }
      chunks.push(chunk);
    }
    i = end;
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'latin1');
  return Buffer.concat([header, body]);
}

/** The image without metadata (see above). */
export function stripMetadata(type: RasterType, buf: Buffer): Buffer {
  switch (type) {
    case 'image/png':
      return stripPng(buf);
    case 'image/jpeg':
      return stripJpeg(buf);
    case 'image/webp':
      return stripWebp(buf);
    case 'image/gif':
      return buf;
  }
}
