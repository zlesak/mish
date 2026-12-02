import { IMAGE_ID } from '@mish/content/schema';

/**
 * Chapter images (#51, ADR 0007 R58). The bytes live in the GridFS bucket `chapter_images` (`.files`, `.chunks`), the
 * record in the collection `chapter_images` under the same id (the GridFS file's ObjectId as hex). The record is the
 * source of truth: an image exists for the API when its record exists; a GridFS file without a record is an orphan of
 * a crash and the cleanup removes it.
 */
export const CHAPTER_IMAGES_COLLECTION = 'chapter_images';
export const CHAPTER_IMAGES_BUCKET = 'chapter_images';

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
