/**
 * The picture of a model (#674): drawn by the browser of whoever saves the model and uploaded like any other file of a
 * user. The bytes live in the GridFS bucket `models_pictures`, the record in the collection of the same name under the
 * same id. A record is either unused (`modelId` null: uploaded, not saved with a model yet) or belongs to one model,
 * as its `picture` or as the `pending.picture` of files being processed.
 */
export const PICTURES_COLLECTION = 'models_pictures';
export const PICTURES_BUCKET = 'models_pictures';
/** One document per uploader, written by every store in its transaction, so concurrent stores never pass the quota. */
export const PICTURE_UPLOADERS_COLLECTION = 'models_picture_uploaders';

export const PICTURE_WIDTH = 780;
export const PICTURE_HEIGHT = 540;
/** Upload limit, bytes; with the multipart framing it stays under the gateway's default body limit of 1 MiB. */
export const MAX_PICTURE_BYTES = 1_000_000;
/** FILE-034: at most this many unused pictures per uploader. */
export const MAX_UNUSED_PICTURES_PER_UPLOADER = 50;
/** An unused picture older than this is deleted. */
export const UNUSED_PICTURE_TTL_MS = 24 * 3600_000;

export type PictureType = 'image/png' | 'image/webp';

export interface ModelPictureDocument {
  /** = the GridFS file id as 24 lowercase hex characters. */
  _id: string;
  contentType: PictureType;
  /** Size of the stored file (after the metadata was removed). */
  bytes: number;
  sha256: string;
  uploaderId: string;
  created: Date;
  modelId: string | null;
}

export const pictureLocation = (modelId: string, pictureId: string): string =>
  `/api/models/${modelId}/pictures/${pictureId}`;
