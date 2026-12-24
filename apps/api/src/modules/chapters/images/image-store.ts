import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GridFSBucket, ObjectId, type ClientSession, type Db, type MongoClient } from 'mongodb';
import { MAX_SVG_BYTES, sanitizeSvg } from '@mish/content/schema';
import { jpegBroken, PngInspector } from '@mish/model-files';
import { isCommitUnknown } from '@mish/service-kit';
import {
  CHAPTER_IMAGE_UPLOADERS_COLLECTION,
  CHAPTER_IMAGES_BUCKET,
  CHAPTER_IMAGES_COLLECTION,
  MAX_UPLOAD_BYTES,
  type ChapterImageDocument,
  type ImageOrigin,
  type StoredImageType,
} from './image';
import { RequestLostError } from '../../../shared/request-lost';
import { MAX_IMAGE_DIMENSION, sniffImage } from '../../../shared/sniff-image';
import { exifOrientation, MalformedImageError, stripMetadata } from '../../../shared/strip-metadata';

/**
 * The checks and the storage of one chapter image, without Nest: the upload and the Moodle import go through
 * `prepareImage` and `storeImage`. The antivirus step is the caller's (it needs the app's clamd client).
 */

/**
 * `upload`: PNG, JPEG, WebP only (FILE-023). `legacy`: also GIF and whitelisted SVG – the types v1 stored as data URLs,
 * accepted from the Moodle import only (orchestrator decision Q1, V11-5).
 */
export type ImagePolicy = 'upload' | 'legacy';

export type ImageProblem =
  | { readonly code: 'IMAGE_INVALID'; readonly reason: string }
  | { readonly code: 'IMAGE_TOO_LARGE'; readonly width: number; readonly height: number }
  | { readonly code: 'FILE_TOO_LARGE' };

export interface PreparedImage {
  readonly contentType: StoredImageType;
  readonly width: number | null;
  readonly height: number | null;
  /** The bytes to store: metadata removed (FILE-025), SVG in the whitelist's canonical form. */
  readonly data: Buffer;
}

function pngLacksData(bytes: Buffer): boolean {
  const inspector = new PngInspector();
  inspector.feed(bytes);
  return inspector.result() === 'broken';
}

/**
 * Order (chapter.yaml uploadChapterImage): size, type by content and dimensions from the header (no decoding), then –
 * after the caller's antivirus step on the original bytes – `stripMetadata`. Here everything but the antivirus.
 * `svg`: the caller has an SVG in hand (an import entry declared as image/svg+xml); SVG has no magic bytes,
 * so it is never guessed from content, and only the legacy policy accepts it.
 */
export function prepareImage(
  bytes: Buffer,
  options: { policy: ImagePolicy; svg?: boolean },
): { ok: true; image: PreparedImage } | { ok: false; problem: ImageProblem } {
  if (bytes.length > MAX_UPLOAD_BYTES) return { ok: false, problem: { code: 'FILE_TOO_LARGE' } };
  if (options.svg) {
    if (options.policy !== 'legacy') return { ok: false, problem: { code: 'IMAGE_INVALID', reason: 'type' } };
    if (bytes.length > MAX_SVG_BYTES) return { ok: false, problem: { code: 'IMAGE_INVALID', reason: 'svg-size' } };
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return { ok: false, problem: { code: 'IMAGE_INVALID', reason: 'svg-encoding' } };
    }
    const clean = sanitizeSvg(text); // CH-027: only the whitelist's canonical SVG is ever stored
    if (clean === null) return { ok: false, problem: { code: 'IMAGE_INVALID', reason: 'svg-rejected' } };
    const data = Buffer.from(clean, 'utf8');
    if (data.length > MAX_SVG_BYTES) return { ok: false, problem: { code: 'IMAGE_INVALID', reason: 'svg-size' } };
    return { ok: true, image: { contentType: 'image/svg+xml', width: null, height: null, data } };
  }
  const sniffed = sniffImage(bytes, { allowGif: options.policy === 'legacy' });
  if (!sniffed.ok) {
    return {
      ok: false,
      problem:
        sniffed.code === 'IMAGE_TOO_LARGE'
          ? { code: 'IMAGE_TOO_LARGE', width: sniffed.width, height: sniffed.height }
          : { code: 'IMAGE_INVALID', reason: sniffed.reason },
    };
  }
  // #721: the chunks or segments must reach picture data and the end. Nothing is unpacked in the request.
  if ((sniffed.type === 'image/png' && pngLacksData(bytes)) || (sniffed.type === 'image/jpeg' && jpegBroken([bytes])))
    return { ok: false, problem: { code: 'IMAGE_INVALID', reason: 'structure' } };
  let data: Buffer;
  try {
    data = stripMetadata(sniffed.type, bytes);
  } catch (e) {
    if (e instanceof MalformedImageError) return { ok: false, problem: { code: 'IMAGE_INVALID', reason: 'structure' } };
    throw e;
  }
  // The display size (MAJOR-4): orientations 5–8 turn the stored pixels by 90°, so width and height swap; the reader
  // reserves this box (CLS) and the browser rotates by the kept orientation. Only for JPEG and PNG: Chromium does not
  // apply the orientation of a WebP (DEVCR-V11-5 R3-1), so a swapped box would have the wrong aspect ratio (#234).
  const turned = sniffed.type !== 'image/webp' && exifOrientation(sniffed.type, data) >= 5;
  const [width, height] = turned ? [sniffed.height, sniffed.width] : [sniffed.width, sniffed.height];
  return { ok: true, image: { contentType: sniffed.type, width, height, data } };
}

/** The Problem of an image check (chapter.yaml uploadChapterImage 413/422). */
export function problemOf(problem: ImageProblem): {
  code: 'IMAGE_INVALID' | 'IMAGE_TOO_LARGE' | 'FILE_TOO_LARGE';
  params?: Record<string, unknown>;
} {
  switch (problem.code) {
    case 'IMAGE_TOO_LARGE':
      return { code: 'IMAGE_TOO_LARGE', params: { maxWidth: MAX_IMAGE_DIMENSION, maxHeight: MAX_IMAGE_DIMENSION } };
    case 'FILE_TOO_LARGE':
      return { code: 'FILE_TOO_LARGE', params: { maxMegabytes: MAX_UPLOAD_BYTES / (1024 * 1024) } };
    case 'IMAGE_INVALID':
      return { code: 'IMAGE_INVALID' };
  }
}

export const imagesBucket = (db: Db): GridFSBucket => new GridFSBucket(db, { bucketName: CHAPTER_IMAGES_BUCKET });
export const imagesCollection = (db: Db) => db.collection<ChapterImageDocument>(CHAPTER_IMAGES_COLLECTION);

/**
 * Stores a prepared image: the GridFS file first, then its record (a crash in between leaves only an orphan file the
 * cleanup removes, never a record without bytes). A failed record write removes the file again.
 */
export async function storeImage(
  db: Db,
  image: PreparedImage,
  meta: { uploaderId: string; origin: ImageOrigin; key?: string; now?: Date },
): Promise<ChapterImageDocument> {
  return (await store(db, image, meta, (doc) =>
    imagesCollection(db)
      .insertOne(doc)
      .then(() => true),
  ))!;
}

/** The uploader's unused images (FILE-027: no chapter uses them), the FILE-029 count; served by the chapter_ids index. */
export const unusedImagesOf = (db: Db, uploaderId: string, session?: ClientSession): Promise<number> =>
  imagesCollection(db).countDocuments({ uploaderId, chapterIds: [] }, session === undefined ? {} : { session });

/**
 * `storeImage` within the FILE-029 quota: the record is written only if the uploader has fewer than `max` unused
 * images, in one transaction that first writes the uploader's document (CHAPTER_IMAGE_UPLOADERS_COLLECTION), so
 * concurrent stores of one uploader are serialized and never pass the quota together. Over the quota: null, and the
 * GridFS file written before is removed again (no record ever pointed to it). The same when `lost` says, inside the
 * transaction, that the request of the upload is lost: then RequestLostError.
 */
export async function storeImageWithinQuota(
  client: MongoClient,
  db: Db,
  image: PreparedImage,
  meta: { uploaderId: string; origin: ImageOrigin; key?: string; now?: Date },
  max: number,
  lost: () => boolean = () => false,
): Promise<ChapterImageDocument | null> {
  const uploaders = db.collection<{ _id: string; stores: number }>(CHAPTER_IMAGE_UPLOADERS_COLLECTION);
  return store(db, image, meta, async (doc) => {
    const session = client.startSession();
    let inserted = false;
    try {
      await session.withTransaction(async () => {
        inserted = false;
        await uploaders.updateOne({ _id: meta.uploaderId }, { $inc: { stores: 1 } }, { upsert: true, session });
        if ((await unusedImagesOf(db, meta.uploaderId, session)) >= max) return;
        if (lost()) throw new RequestLostError();
        await imagesCollection(db).insertOne(doc, { session });
        inserted = true;
      });
    } finally {
      await session.endSession();
    }
    return inserted;
  });
}

/** The GridFS file, then the record by `insert` (false = not written: the file goes again, null). */
async function store(
  db: Db,
  image: PreparedImage,
  meta: { uploaderId: string; origin: ImageOrigin; key?: string; now?: Date },
  insert: (doc: ChapterImageDocument) => Promise<boolean>,
): Promise<ChapterImageDocument | null> {
  const id = new ObjectId();
  const sha256 = createHash('sha256').update(image.data).digest('hex');
  await pipeline(Readable.from([image.data]), imagesBucket(db).openUploadStreamWithId(id, id.toHexString()));
  const doc: ChapterImageDocument = {
    _id: id.toHexString(),
    contentType: image.contentType,
    width: image.width,
    height: image.height,
    bytes: image.data.length,
    sha256,
    uploaderId: meta.uploaderId,
    created: meta.now ?? new Date(),
    chapterIds: [],
    origin: meta.origin,
    ...(meta.key === undefined ? {} : { key: meta.key }),
  };
  let inserted: boolean;
  try {
    inserted = await insert(doc);
  } catch (e) {
    // #737: after an unknown result the record may be there. The bytes stay; the cleanup removes a file without a record.
    if (!isCommitUnknown(e)) await deleteImageFile(db, id.toHexString());
    throw e;
  }
  if (!inserted) {
    await deleteImageFile(db, id.toHexString());
    return null;
  }
  return doc;
}

/** The stored bytes of an image (≤ 5 MB: whole in memory is fine; tests). */
export async function readImage(db: Db, id: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of imagesBucket(db).openDownloadStream(new ObjectId(id))) parts.push(chunk as Buffer);
  return Buffer.concat(parts);
}

/** Removes the GridFS file of an image; a file that is already gone is not an error. */
export async function deleteImageFile(db: Db, id: string): Promise<void> {
  try {
    await imagesBucket(db).delete(new ObjectId(id));
  } catch (e) {
    if (!(e instanceof Error && /File not found/i.test(e.message))) throw e;
  }
}

/**
 * Records in the chapter save's transaction which images a chapter uses (FILE-027): adds `chapterId` to every image
 * of `imageIds` and removes it from the images it no longer uses (their 24 h start now). Returns false when one of
 * `imageIds` no longer exists (deleted by the cleanup since it was checked): the save must then abort.
 */
export async function linkImages(
  db: Db,
  session: ClientSession,
  chapterId: string,
  imageIds: readonly string[],
  now = new Date(),
): Promise<boolean> {
  const images = imagesCollection(db);
  if (imageIds.length > 0) {
    const linked = await images.updateMany(
      { _id: { $in: [...imageIds] } },
      { $addToSet: { chapterIds: chapterId } },
      { session },
    );
    if (linked.matchedCount !== new Set(imageIds).size) return false;
  }
  await images.updateMany(
    { chapterIds: chapterId, _id: { $nin: [...imageIds] } },
    { $pull: { chapterIds: chapterId }, $set: { releasedAt: now } },
    { session },
  );
  return true;
}
