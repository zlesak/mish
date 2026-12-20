import { createHash } from 'node:crypto';
import { Transform, type Readable, type TransformCallback } from 'node:stream';
import { GridFSBucket, ObjectId, type Db, type GridFSFile } from 'mongodb';
import { pipeToUpload } from '../../shared/gridfs-upload';
import { FILES_BUCKET } from './model';

/** Metadata stored with each GridFS file. */
export interface StoredFileMeta {
  ownerId: string;
  fileName: string;
  sha256?: string;
}

/** Counts bytes and hashes them on the way through (SHA-256 of the content: idempotency, ETag, audit). */
export class HashingCounter extends Transform {
  readonly hash = createHash('sha256');
  bytes = 0;
  constructor(private readonly limit: number) {
    super();
  }
  override _transform(chunk: Buffer, _: BufferEncoding, done: TransformCallback): void {
    this.bytes += chunk.length;
    if (this.bytes > this.limit) return done(new FileTooLargeError());
    this.hash.update(chunk);
    done(null, chunk);
  }
}

export class FileTooLargeError extends Error {
  constructor() {
    super('file over the upload limit');
    this.name = 'FileTooLargeError';
  }
}

/**
 * GridFS access of the module. Files are streamed in and out (never whole in memory, nfr 150 MB). Every method takes
 * the Db so a job can use the worker's own pool (bulkhead, AS-02).
 */
export const bucket = (db: Db): GridFSBucket => new GridFSBucket(db, { bucketName: FILES_BUCKET });

/** Streams `source` into GridFS under a new id; on any error the partial file is removed (no orphan left by us). */
export async function storeStream(
  db: Db,
  source: Readable,
  meta: StoredFileMeta,
  limit: number,
): Promise<{ id: ObjectId; size: number; sha256: string }> {
  const id = new ObjectId();
  const counter = new HashingCounter(limit);
  const upload = bucket(db).openUploadStreamWithId(id, meta.fileName, { metadata: meta });
  try {
    await pipeToUpload(upload, source, [counter]);
  } catch (e) {
    // No chunk insert is in flight any more (pipeToUpload, #502): the delete removes every chunk.
    await deleteFile(db, id);
    throw e;
  }
  const sha256 = counter.hash.digest('hex');
  await db
    .collection<GridFSFile>(`${FILES_BUCKET}.files`)
    .updateOne({ _id: id }, { $set: { 'metadata.sha256': sha256 } });
  return { id, size: counter.bytes, sha256 };
}

export const openDownload = (db: Db, id: ObjectId, options?: { start?: number; end?: number }): Readable =>
  bucket(db).openDownloadStream(id, options);

export const fileInfo = (db: Db, id: ObjectId): Promise<GridFSFile | null> =>
  db.collection<GridFSFile>(`${FILES_BUCKET}.files`).findOne({ _id: id });

/** The first `bytes` of a file (type sniffing). */
export async function readHead(db: Db, id: ObjectId, size: number, bytes: number): Promise<Buffer> {
  if (size === 0) return Buffer.alloc(0);
  const parts: Buffer[] = [];
  for await (const chunk of openDownload(db, id, { start: 0, end: Math.min(size, bytes) })) parts.push(chunk as Buffer);
  return Buffer.concat(parts);
}

/** The whole file as a buffer: only for small files (CSV ≤ 1 MB, checked by the caller). */
export async function readAll(db: Db, id: ObjectId): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of openDownload(db, id)) parts.push(chunk as Buffer);
  return Buffer.concat(parts);
}

/** FILE-008: a missing file is skipped without an error. */
export async function deleteFile(db: Db, id: ObjectId): Promise<boolean> {
  try {
    await bucket(db).delete(id);
    return true;
  } catch (e) {
    if (e instanceof Error && /File not found/i.test(e.message)) return false;
    throw e;
  }
}

/**
 * FILE-006/FILE-007: deletes every file; a failure of one does not stop the others. Returns the ids that could not be
 * deleted (the cleanup retries them later, AS-06).
 */
export async function deleteFiles(
  db: Db,
  ids: readonly string[],
  remove: (db: Db, id: ObjectId) => Promise<boolean> = deleteFile,
): Promise<string[]> {
  const failed: string[] = [];
  for (const id of new Set(ids)) {
    if (!/^[0-9a-f]{24}$/i.test(id)) continue;
    try {
      await remove(db, new ObjectId(id));
    } catch {
      failed.push(id);
    }
  }
  return failed;
}
