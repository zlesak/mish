import { Writable, type Readable, type Transform } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import type { GridFSBucketWriteStream } from 'mongodb';

/**
 * Forwards one write at a time to a GridFS upload stream and remembers the write that is still in flight. The upload
 * stream calls a write back only once the chunk insert it started has settled (a write of at most one chunk starts at
 * most one insert), so `settled()` resolves when no insert of this upload can still land.
 */
class UploadSink extends Writable {
  private inFlight: Promise<void> = Promise.resolve();

  constructor(private readonly upload: GridFSBucketWriteStream) {
    super();
    // An upload error reaches the sink through the write callback or `finished`; with no listener the stream's own
    // 'error' event would be thrown.
    upload.on('error', () => undefined);
  }

  override _write(chunk: Buffer, _: BufferEncoding, done: (error?: Error | null) => void): void {
    this.inFlight = this.forward(chunk).then(
      () => done(),
      (error: Error) => done(error),
    );
  }

  /**
   * In pieces of at most one chunk, one after another: a write that fills more than one chunk starts all its inserts
   * at once and is called back at the first failed one while the others may still land. The cost: chunk inserts no
   * longer run in parallel, so one large in-memory buffer stores slower (50 MB: about 160 ms → 540 ms); streamed HTTP
   * uploads in 64 KB pieces are unaffected (about 700 ms either way).
   */
  private async forward(data: Buffer): Promise<void> {
    const size = this.upload.chunkSizeBytes;
    for (let at = 0; at < data.length; at += size) {
      await new Promise<void>((resolve, reject) =>
        this.upload.write(data.subarray(at, at + size), (error) => (error ? reject(error) : resolve())),
      );
    }
  }

  override _final(done: (error?: Error | null) => void): void {
    this.upload.end();
    this.inFlight = finished(this.upload).then(
      () => done(),
      (error: Error) => done(error),
    );
  }

  settled(): Promise<void> {
    return this.inFlight;
  }
}

/**
 * `pipeline(source, ...through, upload)` for a GridFS upload stream (#502). When the pipeline fails (the source or a
 * transform throws, the signal aborts, an insert fails), it rejects only after the chunk insert in flight has settled,
 * so the caller's delete by file id that follows removes every chunk. A plain `pipeline()` rejects at once: a late
 * insert then lands after the delete and stays as an orphan chunk. `upload.abort()` has the same race (it deletes
 * the chunks at once and does not wait for an insert in flight).
 */
export async function pipeToUpload(
  upload: GridFSBucketWriteStream,
  source: Readable,
  through: readonly Transform[] = [],
  options: { signal?: AbortSignal } = {},
): Promise<void> {
  const sink = new UploadSink(upload);
  try {
    await pipeline([source, ...through, sink], options);
  } catch (e) {
    await sink.settled();
    upload.destroy();
    throw e;
  }
}
