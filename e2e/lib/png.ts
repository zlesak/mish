// A real PNG of any size made in memory (zlib from Node, no dependency), for the editor's image tests: a picture wider
// than the editor's 2560 px limit so the shrinking in the browser is checked on real pixels. A horizontal gradient with
// a little per-row variation, so it is not a flat colour but still compresses to a few hundred kB.
import { deflateSync, inflateSync } from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (bytes: Buffer) => {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/**
 * `text` adds tEXt chunks (keyword → value) after the header: metadata such as a camera's location, which neither the
 * browser's re-encoding nor the server's metadata strip may keep (FILE-025, exit-v11).
 */
export function makePng(width: number, height: number, { text = {} }: { text?: Record<string, string> } = {}): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bit, RGB, no interlace
  const row = 1 + width * 3;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const start = y * row;
    for (let x = 0; x < width; x++) {
      const at = start + 1 + x * 3;
      raw[at] = (x * 255) / width;
      raw[at + 1] = (y * 255) / height;
      raw[at + 2] = (x + y) & 0xff;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...Object.entries(text).map(([keyword, value]) => chunk('tEXt', Buffer.from(`${keyword}\0${value}`, 'latin1'))),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The bytes of the pixels of an 8-bit RGB or RGBA PNG without interlace, as a browser's screenshot is. */
function pixels(png: Buffer): { width: number; channels: number; bytes: Buffer } {
  const width = png.readUInt32BE(16);
  const channels = png[25] === 6 ? 4 : 3;
  if (png[24] !== 8 || (png[25] !== 2 && png[25] !== 6) || png[28] !== 0) throw new Error('not such a PNG');
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) {
    if (png.toString('ascii', at + 4, at + 8) === 'IDAT')
      data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const raw = inflateSync(Buffer.concat(data));
  const row = width * channels;
  const bytes = Buffer.alloc((raw.length / (row + 1)) * row);
  for (let y = 0, at = 0; at < bytes.length; y++) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x++, at++) {
      const left = x >= channels ? bytes[at - channels]! : 0;
      const up = y ? bytes[at - row]! : 0;
      const corner = y && x >= channels ? bytes[at - row - channels]! : 0;
      // The filters of the PNG specification: none, Sub, Up, Average, Paeth.
      const guess = left + up - corner;
      const [a, b, c] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
      const paeth = a <= b && a <= c ? left : b <= c ? up : corner;
      const predicted = [0, left, up, (left + up) >> 1, paeth][filter!]!;
      bytes[at] = raw[y * (row + 1) + 1 + x]! + predicted;
    }
  }
  return { width, channels, bytes };
}

/**
 * How much of a difference is the renderer's noise on a still scene (#808: one pixel by 3 levels, nine pixels by 1):
 * a few pixels a few levels off, and some more by one level.
 */
const NOISE = { pixels: 4, levels: 4, faint: 32 };

/** Whether two screenshots show the same: equal but for {@link NOISE}. A moved picture is not. */
export function samePicture(first: Buffer, second: Buffer): boolean {
  if (first.equals(second)) return true;
  const [a, b] = [pixels(first), pixels(second)];
  if (a.width !== b.width || a.channels !== b.channels || a.bytes.length !== b.bytes.length) return false;
  let off = 0;
  let faint = 0;
  for (let at = 0; at < a.bytes.length; at += a.channels) {
    let most = 0;
    for (let c = 0; c < a.channels; c++) most = Math.max(most, Math.abs(a.bytes[at + c]! - b.bytes[at + c]!));
    if (most > NOISE.levels || (most > 1 && ++off > NOISE.pixels) || (most === 1 && ++faint > NOISE.faint))
      return false;
  }
  return true;
}
