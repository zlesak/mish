// Checks of an upload that need more of the file than its head (#721): a picture that is cut or damaged, and an areas
// CSV that is not UTF-8. Streamed: nothing of a picture is kept, whatever its size.
import { addAbortSignal, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflate } from 'node:zlib';
import { JpegInspector, PngInspector, PNG_MAX_RAW_BYTES } from '@mish/model-files';

/** Unpacking that takes longer says nothing about the picture: it passes. */
const UNPACK_MS = 15_000;

/** A new stream of the whole file on every call. */
type Open = () => Readable;

/** Feeds the file until the inspector needs no more of it. */
async function inspect(open: Open, inspector: JpegInspector | PngInspector, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const stream = open();
  try {
    // The abort destroys the stream, so it also ends a read that delivers nothing.
    for await (const chunk of addAbortSignal(signal, stream)) {
      inspector.feed(chunk as Buffer);
      if (inspector.decided) break;
    }
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    stream.destroy();
  }
}

async function jpegIsBroken(open: Open, signal: AbortSignal): Promise<boolean> {
  const inspector = new JpegInspector();
  await inspect(open, inspector, signal);
  return inspector.broken();
}

/**
 * Whether the picture data unpacks to at least `length` bytes. It stops there (a "zip bomb"). Also true once
 * unpacking has taken `limit` ms; waiting for the file does not count, so a slow database passes nothing.
 */
async function unpacks(open: Open, length: number, signal: AbortSignal, limit: number): Promise<boolean> {
  const inspector = new PngInspector();
  const enough = new AbortController();
  const started = performance.now();
  let waited = 0;
  let waitingSince: number | null = started;
  const late = () => {
    const now = performance.now();
    return now - started - waited - (waitingSince === null ? 0 : now - waitingSince) > limit;
  };
  let found = 0;
  try {
    await pipeline(
      open(),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          waited += performance.now() - waitingSince!;
          waitingSince = null;
          const pieces: Uint8Array[] = [];
          inspector.feed(chunk, (piece) => pieces.push(piece));
          yield* pieces;
          waitingSince = performance.now();
        }
      },
      createInflate(),
      async (source: AsyncIterable<Buffer>) => {
        for await (const out of source) {
          found += out.length;
          if (found >= length || late()) enough.abort();
        }
      },
      { signal: AbortSignal.any([signal, enough.signal]) },
    );
  } catch (error) {
    signal.throwIfAborted();
    if (enough.signal.aborted) return true;
    // Only the decompression says something about the data; a failed read is the job's to retry. A database error
    // may carry a numeric code.
    const { code } = error as { code?: unknown };
    if (typeof code === 'string' && code.startsWith('Z_')) return false;
    throw error;
  }
  return found >= length;
}

async function pngIsBroken(open: Open, signal: AbortSignal, limit: number): Promise<boolean> {
  const inspector = new PngInspector();
  await inspect(open, inspector, signal);
  const result = inspector.result();
  if (result === 'broken') return true;
  if (result === 'unchecked' || result.length > PNG_MAX_RAW_BYTES) return false;
  return !(await unpacks(open, result.length, signal, limit));
}

export const pictureIsBroken = (
  type: 'png' | 'jpeg',
  open: Open,
  signal: AbortSignal,
  unpackMs = UNPACK_MS,
): Promise<boolean> => (type === 'png' ? pngIsBroken(open, signal, unpackMs) : jpegIsBroken(open, signal));
