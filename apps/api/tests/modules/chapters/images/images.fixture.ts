// Test images built in code (no binary fixtures in the repo): real, decodable PNG and JPEG files, a structurally valid
// WebP, and hostile variants (metadata, declared giant dimensions, polyglot trailers). Used only by tests.
import { crc32, deflateSync } from 'node:zlib';
import jpegJs from 'jpeg-js';

export function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** An RGB PNG of `width` × `height`; `declared` overrides the IHDR dimensions (a decompression bomb's header). */
export function makePng(
  width = 4,
  height = 3,
  options: { declared?: [number, number]; text?: string; exif?: Buffer; trailer?: Buffer; extra?: Buffer[] } = {},
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(options.declared?.[0] ?? width, 0);
  ihdr.writeUInt32BE(options.declared?.[1] ?? height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((width * 3 + 1) * height, 0x7f);
  for (let y = 0; y < height; y++) raw[y * (width * 3 + 1)] = 0; // filter type none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    ...(options.text ? [pngChunk('tEXt', Buffer.from(`Comment\0${options.text}`, 'latin1'))] : []),
    ...(options.exif ? [pngChunk('eXIf', options.exif)] : []),
    ...(options.extra ?? []),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
    ...(options.trailer ? [options.trailer] : []),
  ]);
}

/** A JPEG segment FF <marker> <length> <data>. */
export const jpegSegment = (marker: number, data: Buffer): Buffer => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};

/** An EXIF APP1 with a GPS-looking marker text (the bytes a test then looks for). */
export const GPS_MARKER = 'GPS-50.0755N-14.4378E';
export const exifApp1 = (): Buffer =>
  jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), Buffer.from(GPS_MARKER, 'latin1')]));

/** A real baseline JPEG (jpeg-js); `insert` segments go right after SOI (where cameras put APP1). */
export function makeJpeg(
  width = 8,
  height = 8,
  options: { insert?: Buffer[]; trailer?: Buffer; declared?: [number, number] } = {},
): Buffer {
  const pixels = Buffer.alloc(width * height * 4, 0x80);
  const encoded = Buffer.from(jpegJs.encode({ data: pixels, width, height }, 90).data);
  let out = Buffer.concat([encoded.subarray(0, 2), ...(options.insert ?? []), encoded.subarray(2)]);
  if (options.declared) {
    out = Buffer.from(out);
    const sof = out.indexOf(Buffer.from([0xff, 0xc0]));
    out.writeUInt16BE(options.declared[1], sof + 5);
    out.writeUInt16BE(options.declared[0], sof + 7);
  }
  return options.trailer ? Buffer.concat([out, options.trailer]) : out;
}

function riffChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

/** A WebP container (VP8X + VP8L header) of `width` × `height`, optionally with EXIF and XMP chunks. */
export function makeWebp(width = 4, height = 3, options: { exif?: Buffer; xmp?: Buffer } = {}): Buffer {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = (options.exif ? 0x08 : 0) | (options.xmp ? 0x04 : 0);
  vp8x.writeUIntLE(width - 1, 4, 3);
  vp8x.writeUIntLE(height - 1, 7, 3);
  const vp8l = Buffer.alloc(9);
  vp8l[0] = 0x2f;
  vp8l.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
  const body = Buffer.concat([
    riffChunk('VP8X', vp8x),
    riffChunk('VP8L', vp8l),
    ...(options.exif ? [riffChunk('EXIF', options.exif)] : []),
    ...(options.xmp ? [riffChunk('XMP ', options.xmp)] : []),
  ]);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(4 + body.length, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}

/** A GIF header of `width` × `height` (enough for sniffing). */
export function makeGif(width = 2, height = 2): Buffer {
  const b = Buffer.from('GIF89a\0\0\0\0\0\0\0', 'latin1');
  b.writeUInt16LE(width, 6);
  b.writeUInt16LE(height, 8);
  return Buffer.concat([b, Buffer.from([0x3b])]);
}

/** The EICAR test string (antivirus test file, harmless). */
export const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

export const dataUrl = (type: string, bytes: Buffer): string => `data:${type};base64,${bytes.toString('base64')}`;

/**
 * A TIFF block as cameras write it into Exif (little endian): IFD0 with Orientation (0x0112) and an ImageDescription
 * (0x010E) holding GPS_MARKER, the stand-in for location and other personal tags. Synthetic, low-entropy.
 */
export function exifTiff(orientation: number): Buffer {
  const text = Buffer.from(`${GPS_MARKER}\0`, 'latin1');
  const entries = 2;
  const ifdSize = 2 + entries * 12 + 4;
  const textOffset = 8 + ifdSize;
  const b = Buffer.alloc(textOffset + text.length);
  b.write('II', 0, 'latin1');
  b.writeUInt16LE(42, 2);
  b.writeUInt32LE(8, 4);
  b.writeUInt16LE(entries, 8);
  // 0x010E ImageDescription, ASCII, count, offset
  b.writeUInt16LE(0x010e, 10);
  b.writeUInt16LE(2, 12);
  b.writeUInt32LE(text.length, 14);
  b.writeUInt32LE(textOffset, 18);
  // 0x0112 Orientation, SHORT, 1, value
  b.writeUInt16LE(0x0112, 22);
  b.writeUInt16LE(3, 24);
  b.writeUInt32LE(1, 26);
  b.writeUInt16LE(orientation, 30);
  b.writeUInt32LE(0, 34); // no next IFD
  text.copy(b, textOffset);
  return b;
}

/** An Exif APP1 with Orientation `orientation` and a GPS-like tag. */
export const exifOrientationApp1 = (orientation: number): Buffer =>
  jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exifTiff(orientation)]));
