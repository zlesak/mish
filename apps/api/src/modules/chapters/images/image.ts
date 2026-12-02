import { IMAGE_ID } from '@mish/content/schema';

/**
 * Chapter images (#51, ADR 0007 R58). The bytes live in the GridFS bucket `chapter_images` (`.files`, `.chunks`), the
 * record in the collection `chapter_images` under the same id (the GridFS file's ObjectId as hex). The record is the
 * source of truth: an image exists for the API when its record exists; a GridFS file without a record is an orphan of
 * a crash and the cleanup removes it.
 */
export const CHAPTER_IMAGES_COLLECTION = 'chapter_images';
export const CHAPTER_IMAGES_BUCKET = 'chapter_images';

/**
 * One document per uploader, `{ _id: sub }`, written by every quota-checked image store of that uploader in its
 * transaction (FILE-029): two concurrent stores write the same document, so one conflicts and is retried after the
 * other committed, and the count of unused images it then reads includes the other's image. It holds nothing beyond the
 * uploader's id and a counter of stores.
 */
export const CHAPTER_IMAGE_UPLOADERS_COLLECTION = 'chapter_image_uploaders';

/**
 * FILE-029 (#234): at most this many unused images (no chapter uses them) per uploader for uploadChapterImage and the
 * data URLs of a chapter save; the cleanup (FILE-027) deletes them after 24 h. Bounds what one teacher can make the
 * server store and scan (≤ 200 × 5 MB) between two cleanups, far above a chapter being written (images are used on its
 * first save).
 */
export const MAX_UNUSED_IMAGES_PER_UPLOADER = 200;

/** Upload limit (FILE-024, chapter.yaml uploadChapterImage): 5 MB. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** An unused image older than this is deleted (FILE-027). */
export const UNUSED_IMAGE_TTL_MS = 24 * 3600_000;
/**
 * At most this many data-URL images are turned into files by one chapter save (transitional path until V11-6, the
 * Moodle import and the migration excepted): each costs a clamd scan, so a document of 2000 tiny images cannot make
 * one save scan 2000 times. Identical data URLs in one document count once.
 */
export const MAX_DATA_URL_IMAGES_PER_SAVE = 20;

export type StoredImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'image/svg+xml';

/** Where an image came from (diagnostics, the migration's down()). */
export type ImageOrigin = 'upload' | 'content' | 'import' | 'migration';

export interface ChapterImageDocument {
  /** = the GridFS file id as 24 lowercase hex characters (IMAGE_ID). */
  _id: string;
  contentType: StoredImageType;
  /** From the header (FILE-024); null for SVG (vector, sized by the page). */
  width: number | null;
  height: number | null;
  /** Size of the stored file (after the metadata was removed). */
  bytes: number;
  /** SHA-256 of the stored file: ETag, the migration's idempotency. */
  sha256: string;
  uploaderId: string;
  created: Date;
  /** Chapters whose content uses the image; written in the chapter save's transaction (FILE-027). */
  chapterIds: string[];
  /** When a chapter last stopped using it: the 24 h of FILE-027 count from here (else from `created`). */
  releasedAt?: Date;
  origin: ImageOrigin;
  /** Idempotency-Key of the upload (unique per uploader). */
  key?: string;
}

/** chapter.yaml `ChapterImage`. */
export interface ChapterImageView {
  imageId: string;
  contentType: StoredImageType;
  width: number;
  height: number;
  bytes: number;
}

export const isImageId = (value: unknown): value is string => typeof value === 'string' && IMAGE_ID.test(value);

export const imageLocation = (id: string): string => `/api/chapters/images/${id}`;
