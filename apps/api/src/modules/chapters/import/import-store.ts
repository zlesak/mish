import { createHash } from 'node:crypto';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { GridFSBucket, ObjectId, type Db } from 'mongodb';
import { pipeToUpload } from '../../../shared/gridfs-upload';
import type { ZipSource } from './zip';

// Storage of uploaded Moodle archives: the GridFS bucket of the `chapters` module (AR-02 prefix) and the import
// records. An archive lives only while its import runs; the job deletes it at the end and the cleanup removes what a
// crash left behind (AS-06).

export const IMPORTS_COLLECTION = 'chapters_imports';
export const IMPORT_FILES_BUCKET = 'chapters_import_files';

export interface ImportDocument {
  /** = the GridFS file id. */
  _id: ObjectId;
  ownerId: string;
  /** Idempotency-Key (unique per owner). */
  key: string;
  fileName: string;
  size: number;
  sha256: string;
  /** The main model of a new chapter; null for an import into an existing chapter (PV-12). */
  mainModelId: string | null;
  /** PV-12 (R93): the expected version and the mode of an import into the existing chapter `chapterId`; null = new. */
  target?: { version: number; mode: 'replace' | 'append' } | null;
  /** The roles of the one who started it, for the permission decided again when the result is written (S9). */
  initiatorRoles?: ('student' | 'teacher' | 'admin')[];
  operationId: string;
  /** The id the new chapter will get (fixed up front, so a retried job cannot create a second chapter), or the target. */
  chapterId: string;
  state: 'stored' | 'done';
  created: Date;
}

export const importBucket = (db: Db) => new GridFSBucket(db, { bucketName: IMPORT_FILES_BUCKET });

export class ArchiveTooLargeError extends Error {}

class Counter extends Transform {
  readonly hash = createHash('sha256');
  bytes = 0;
  constructor(private readonly limit: number) {
    super();
  }
  override _transform(chunk: Buffer, _: BufferEncoding, done: TransformCallback): void {
    this.bytes += chunk.length;
    if (this.bytes > this.limit) return done(new ArchiveTooLargeError('archive over the upload limit'));
    this.hash.update(chunk);
    done(null, chunk);
  }
}

/** Streams the upload into GridFS (never whole in memory); on any error the partial file is removed. */
export async function storeArchive(
  db: Db,
  source: Readable,
  meta: { ownerId: string; fileName: string },
  limit: number,
): Promise<{ id: ObjectId; size: number; sha256: string }> {
  const id = new ObjectId();
  const counter = new Counter(limit);
  const upload = importBucket(db).openUploadStreamWithId(id, meta.fileName, { metadata: meta });
  try {
    await pipeToUpload(upload, source, [counter]);
  } catch (e) {
    // No chunk insert is in flight any more (pipeToUpload, #502): the delete removes every chunk.
    await deleteArchive(db, id);
    throw e;
  }
  return { id, size: counter.bytes, sha256: counter.hash.digest('hex') };
}

export async function deleteArchive(db: Db, id: ObjectId): Promise<void> {
  try {
    await importBucket(db).delete(id);
  } catch (e) {
    if (!(e instanceof Error && /File not found/i.test(e.message))) throw e;
  }
}

export const openArchive = (db: Db, id: ObjectId): Readable => importBucket(db).openDownloadStream(id);

/** Random access to a stored archive for the ZIP reader: GridFS range reads, nothing on disk. */
export function gridFsSource(db: Db, id: ObjectId, size: number): ZipSource {
  const stream = (offset: number, length: number): Readable =>
    length === 0 ? Readable.from([]) : importBucket(db).openDownloadStream(id, { start: offset, end: offset + length });
  return {
    size,
    stream,
    async read(offset, length) {
      const parts: Buffer[] = [];
      for await (const chunk of stream(offset, length)) parts.push(chunk as Buffer);
      return Buffer.concat(parts);
    },
  };
}
