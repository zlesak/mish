// A check of the PNG file itself (#703): not every browser refuses to decode a cut or damaged picture. Only what is
// certainly broken is refused; whatever cannot be judged within the bounds passes.

interface Sliced {
  readonly size: number;
  slice(start?: number, end?: number): Blob;
}

/** Bounds of the walk through the chunks: a usual encoder writes a few thousand at most. */
export const PNG_MAX_CHUNKS = 100_000;
const WALK_MS = 2_000;
/** The unpacked length of an 8192 × 8192 picture at 16-bit RGBA fits (537 MB). Only counted, never kept. */
export const PNG_MAX_RAW_BYTES = 600 * 1024 * 1024;
export const UNPACK_MS = 15_000;
const BLOCK = 256 * 1024;

const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** First column, first row, column step, row step of the seven passes of an interlaced picture (Adam7). */
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const; // prettier-ignore

/** How long the unpacked data must be: every row of every pass is a filter byte and its pixels. */
export function rawLength(width: number, height: number, depth: number, colour: number, interlace: number) {
  const bits = depth * (CHANNELS[colour] ?? 0);
  return (interlace ? ADAM7 : [[0, 0, 1, 1] as const]).reduce((total, [x, y, dx, dy]) => {
    const columns = Math.ceil((width - x) / dx);
    const rows = Math.ceil((height - y) / dy);
    return columns > 0 && rows > 0 ? total + rows * (1 + Math.ceil((columns * bits) / 8)) : total;
  }, 0);
}

/**
 * The chunks from the header over the data to IEND: `broken` when they do not get there (a cut file), else the data
 * and the length it has to unpack to, when both can be told. Read in blocks, so that many small chunks cost little.
 */
async function walk(file: Sliced): Promise<'broken' | 'unchecked' | { data: Blob[]; length: number }> {
  const until = performance.now() + WALK_MS;
  let block = new DataView(new ArrayBuffer(0));
  let start = 0;
  const data: Blob[] = [];
  let length = 0;
  let apple = false;
  let at = 8;
  for (let chunks = 0; at + 8 <= file.size; chunks++) {
    // IHDR is read with the 13 bytes of its content.
    if (at < start || at + Math.min(21, file.size - at) > start + block.byteLength) {
      if (performance.now() > until) return 'unchecked';
      start = at;
      block = new DataView(await file.slice(at, at + BLOCK).arrayBuffer());
    }
    if (chunks >= PNG_MAX_CHUNKS) return 'unchecked';
    const offset = at - start;
    const size = block.getUint32(offset);
    const type = String.fromCharCode(...new Uint8Array(block.buffer, offset + 4, 4));
    if (type === 'IEND') return data.length === 0 ? 'broken' : apple || length === 0 ? 'unchecked' : { data, length };
    if (type === 'IHDR' && offset + 21 <= block.byteLength) {
      const p = offset + 8;
      const colour = block.getUint8(p + 9);
      if (colour in CHANNELS)
        length = rawLength(
          block.getUint32(p),
          block.getUint32(p + 4),
          block.getUint8(p + 8),
          colour,
          block.getUint8(p + 12),
        );
    }
    apple ||= type === 'CgBI';
    if (type === 'IDAT') data.push(file.slice(at + 8, at + 8 + size));
    at += 12 + size;
  }
  return 'broken';
}

/** Whether the data unpacks to at least `length` bytes. Nothing is kept, and it stops there (a "zip bomb"). */
async function unpacks(data: Blob, length: number): Promise<boolean> {
  if (typeof DecompressionStream === 'undefined' || typeof data.stream !== 'function') return true;
  const reader = data.stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const until = performance.now() + UNPACK_MS;
  try {
    for (let found = 0; found < length;) {
      const { done, value } = await reader.read();
      if (done) return false;
      found += value.byteLength;
      if (performance.now() > until) return true;
    }
    return true;
  } catch (error) {
    // The file could not be read (a DOMException): that says nothing about its data. Bytes after the end of the data
    // are an error to Chromium, which also drops what is still queued, and no damage: libpng only warns (the decoder
    // still judges the picture).
    return error instanceof DOMException || (error instanceof Error && /junk|after the end/i.test(error.message));
  } finally {
    // Not awaited: the rest is not wanted.
    void reader.cancel().catch(() => undefined);
  }
}

export async function pngBroken(file: Sliced): Promise<boolean> {
  const found = await walk(file);
  if (found === 'broken') return true;
  if (found === 'unchecked' || found.length > PNG_MAX_RAW_BYTES) return false;
  return !(await unpacks(new Blob(found.data), found.length));
}
