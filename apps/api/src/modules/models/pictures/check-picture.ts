import { PngInspector } from '@mish/model-files';
import { sniffImage } from '../../../shared/sniff-image';
import { exifOrientation, MalformedImageError, stripMetadata } from '../../../shared/strip-metadata';
import { PICTURE_HEIGHT, PICTURE_WIDTH, type PictureType } from './picture';

/**
 * FILE-032: a model picture is a still PNG or WebP of exactly 780 × 540, told by its content. Returns the bytes to
 * store (metadata removed, pixels untouched) or null for anything else. The size limit is the caller's.
 */
export function checkPicture(bytes: Buffer): { contentType: PictureType; data: Buffer } | null {
  const sniffed = sniffImage(bytes);
  if (!sniffed.ok || (sniffed.type !== 'image/png' && sniffed.type !== 'image/webp')) return null;
  if (sniffed.width !== PICTURE_WIDTH || sniffed.height !== PICTURE_HEIGHT) return null;
  // A rotating orientation would show it as another size than the header says.
  if (exifOrientation(sniffed.type, bytes) !== 1) return null;
  let data: Buffer;
  try {
    data = stripMetadata(sniffed.type, bytes);
  } catch (e) {
    if (e instanceof MalformedImageError) return null;
    throw e;
  }
  const still = sniffed.type === 'image/png' ? stillPng(data) : stillWebp(data);
  return still ? { contentType: sniffed.type, data } : null;
}

/** No APNG chunks, and the chunks reach picture data and the end (as for a chapter image). */
function stillPng(data: Buffer): boolean {
  // `stripMetadata` has checked that every chunk fits.
  for (let i = 8; i + 12 <= data.length; i += 12 + data.readUInt32BE(i))
    if (['acTL', 'fcTL', 'fdAT'].includes(data.toString('latin1', i + 4, i + 8))) return false;
  const inspector = new PngInspector();
  inspector.feed(data);
  return inspector.result() !== 'broken';
}

/** No animation, and exactly one bitstream, of the declared size (`VP8X` states the canvas apart from the frame). */
function stillWebp(data: Buffer): boolean {
  let frames = 0;
  // `stripMetadata` has checked that every chunk fits.
  for (let i = 12; i + 8 <= data.length;) {
    const type = data.toString('latin1', i, i + 4);
    const size = data.readUInt32LE(i + 4);
    const end = i + 8 + size + (size & 1);
    if (type === 'ANIM' || type === 'ANMF') return false;
    if (type === 'VP8X' && (size < 10 || (data[i + 8]! & 0x02) !== 0)) return false;
    if (type === 'VP8 ' || type === 'VP8L') {
      frames++;
      const frame = sniffImage(Buffer.concat([data.subarray(0, 12), data.subarray(i, end)]));
      if (!frame.ok || frame.width !== PICTURE_WIDTH || frame.height !== PICTURE_HEIGHT) return false;
    }
    i = end;
  }
  return frames === 1;
}
