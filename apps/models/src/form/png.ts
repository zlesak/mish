// A check of the PNG file itself (#703): not every browser refuses to decode a cut or damaged picture. Only what is
// certainly broken is refused; whatever cannot be judged within the bounds passes.

import { PngInspector, PNG_MAX_CHUNKS, PNG_MAX_RAW_BYTES, rawLength } from '@mish/model-files';

interface Sliced {
  readonly size: number;
  slice(start?: number, end?: number): Blob;
}

const WALK_MS = 2_000;
export const UNPACK_MS = 15_000;
const BLOCK = 256 * 1024;

export { PNG_MAX_CHUNKS, PNG_MAX_RAW_BYTES, rawLength };

/**
 * The walk through the chunks (the one the server does), block by block so that many small chunks cost little: the
 * picture data as slices of the file and the length it has to unpack to, when both can be told.
 */
type Walked = 'broken' | 'unchecked' | { data: Blob[]; length: number };
async function walk(file: Sliced): Promise<Walked> {
  const until = performance.now() + WALK_MS;
  const inspector = new PngInspector();
  const data: Blob[] = [];
  for (let start = 0; start < file.size && !inspector.decided; start += BLOCK) {
    if (performance.now() > until) return 'unchecked';
    const block = new Uint8Array(await file.slice(start, start + BLOCK).arrayBuffer());
    inspector.feed(block, (piece, offset) => data.push(file.slice(offset, offset + piece.length)));
  }
  const result = inspector.result();
  if (typeof result === 'object') return { data, length: result.length };
  return result;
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
    // eslint-disable-next-line mish/no-dropped-rejection -- the rest of the stream is not wanted
    void reader.cancel().catch(() => undefined);
  }
}

export async function pngBroken(file: Sliced): Promise<boolean> {
  const found = await walk(file);
  if (found === 'broken') return true;
  if (found === 'unchecked' || found.length > PNG_MAX_RAW_BYTES) return false;
  return !(await unpacks(new Blob(found.data), found.length));
}
