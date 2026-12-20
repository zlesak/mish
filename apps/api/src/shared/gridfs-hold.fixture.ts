import { Readable } from 'node:stream';
import { Collection, type Db, type Document } from 'mongodb';
import { vi } from 'vitest';

/**
 * #502: holds the first insert of chunk `n` of a GridFS bucket in flight, so a test can fail the upload while the
 * insert has not landed yet. The held insert goes on once a delete of the bucket's chunks has completed (a delete that
 * did not wait for it: the chunk then lands after the delete, as an orphan) or when `release` resolves (a delete that
 * waits for the insert never comes before it, so the test lets the insert go on by itself). `landed` resolves once
 * the held insert has run, so a test counts what is left after it. The insert of chunk `failChunk` (if set) fails.
 * Restore with `vi.restoreAllMocks()`.
 */
export function holdChunkInsert(
  bucketName: string,
  options: { n: number; release: () => Promise<void>; failChunk?: number },
): { held: Promise<void>; landed: Promise<void> } {
  const chunks = `${bucketName}.chunks`;
  const insertOne = Collection.prototype.insertOne;
  const deleteMany = Collection.prototype.deleteMany;
  let chunksDeleted!: () => void;
  const deleted = new Promise<void>((resolve) => (chunksDeleted = resolve));
  let holding = false;
  let onHold!: () => void;
  const held = new Promise<void>((resolve) => (onHold = resolve));
  let onLanded!: () => void;
  const landed = new Promise<void>((resolve) => (onLanded = resolve));
  vi.spyOn(Collection.prototype, 'deleteMany').mockImplementation(async function (this: Collection, ...args) {
    const result = await deleteMany.apply(this, args as never);
    if (this.collectionName === chunks) chunksDeleted();
    return result as never;
  });
  vi.spyOn(Collection.prototype, 'insertOne').mockImplementation(async function (this: Collection, ...args: unknown[]) {
    if (this.collectionName === chunks && (args[0] as Document).n === options.failChunk)
      throw new Error('chunk insert failed');
    if (!holding && this.collectionName === chunks && (args[0] as Document).n === options.n) {
      holding = true;
      onHold();
      await Promise.race([deleted, options.release()]);
      try {
        return (await insertOne.apply(this, args as never)) as never;
      } finally {
        onLanded();
      }
    }
    return insertOne.apply(this, args as never) as never;
  });
  return { held, landed };
}

/** Over one chunk (255 kB): writing it starts the insert of chunk 0. */
export const UPLOAD_PART = 300 * 1024;

/** A client that sends a second part (over a limit of one part) only once the insert of the first chunk is held. */
export function overLimitWhileHeld(held: Promise<void>): Readable {
  return Readable.from(
    (async function* () {
      yield Buffer.alloc(UPLOAD_PART, 1);
      await held;
      yield Buffer.alloc(UPLOAD_PART, 2);
    })(),
  );
}

/** [files, chunks] of a bucket. */
export const bucketCounts = (db: Db, bucket: string): Promise<number[]> =>
  Promise.all([db.collection(`${bucket}.files`).countDocuments(), db.collection(`${bucket}.chunks`).countDocuments()]);
