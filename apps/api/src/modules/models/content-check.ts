// Checks of an upload that need more of the file than its head (#721): a picture that is cut or damaged, and an areas
// CSV that is not UTF-8. Streamed: nothing of a picture is kept, whatever its size.
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflate } from 'node:zlib';
import { JpegInspector, PngInspector, PNG_MAX_RAW_BYTES } from '@mish/model-files';

/** Unpacking that takes longer says nothing about the picture: it passes. */
const UNPACK_MS = 15_000;

/** A new stream of the whole file on every call. */
type Open = () => Readable;

async function jpegIsBroken(open: Open): Promise<boolean> {
  const inspector = new JpegInspector();
  for await (const chunk of open()) inspector.feed(chunk as Buffer);
  return inspector.broken();
}

/** Whether the picture data unpacks to at least `length` bytes. It stops there (a "zip bomb"). */
async function unpacks(open: Open, length: number, signal: AbortSignal): Promise<boolean> {
  const inspector = new PngInspector();
  const enough = new AbortController();
  const late = AbortSignal.timeout(UNPACK_MS);
  let found = 0;
  try {
    await pipeline(
      open(),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          const pieces: Uint8Array[] = [];
          inspector.feed(chunk, (piece) => pieces.push(piece));
          yield* pieces;
        }
      },
      createInflate(),
      async (source: AsyncIterable<Buffer>) => {
        for await (const out of source) {
          found += out.length;
          if (found >= length) enough.abort();
        }
      },
      { signal: AbortSignal.any([signal, enough.signal, late]) },
    );
  } catch (error) {
    signal.throwIfAborted();
    if (enough.signal.aborted || late.aborted) return true;
    // Only the decompression says something about the data; a failed read is the job's to retry.
    if ((error as NodeJS.ErrnoException).code?.startsWith('Z_')) return false;
    throw error;
  }
  return found >= length;
}

async function pngIsBroken(open: Open, signal: AbortSignal): Promise<boolean> {
  const inspector = new PngInspector();
  for await (const chunk of open()) {
    inspector.feed(chunk as Buffer);
    if (inspector.decided) break;
  }
  const result = inspector.result();
  if (result === 'broken') return true;
  if (result === 'unchecked' || result.length > PNG_MAX_RAW_BYTES) return false;
  return !(await unpacks(open, result.length, signal));
}

export const pictureIsBroken = (type: 'png' | 'jpeg', open: Open, signal: AbortSignal): Promise<boolean> =>
  type === 'png' ? pngIsBroken(open, signal) : jpegIsBroken(open);
