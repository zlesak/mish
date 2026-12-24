import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GridFSBucket, ObjectId, type ClientSession, type Db, type MongoClient } from 'mongodb';
import { isCommitUnknown } from '@mish/service-kit';
import { RequestLostError } from '../../../shared/request-lost';
import { deleteFiles } from '../file-store';
import type { ModelPicture } from '../model';
import {
  MAX_UNUSED_PICTURES_PER_UPLOADER,
  PICTURE_UPLOADERS_COLLECTION,
  PICTURES_BUCKET,
  PICTURES_COLLECTION,
  type ModelPictureDocument,
  type PictureType,
} from './picture';

export const picturesBucket = (db: Db): GridFSBucket => new GridFSBucket(db, { bucketName: PICTURES_BUCKET });
export const picturesCollection = (db: Db) => db.collection<ModelPictureDocument>(PICTURES_COLLECTION);

export const unusedPicturesOf = (db: Db, uploaderId: string, session?: ClientSession): Promise<number> =>
  picturesCollection(db).countDocuments({ uploaderId, modelId: null }, session === undefined ? {} : { session });

/**
 * Stores a checked picture: the GridFS file first, then its record (a crash in between leaves only a file the cleanup
 * removes). The record is written only within the uploader's quota (FILE-034): null over it. `lost` says that the
 * request of the upload is gone: then nothing is kept (RequestLostError).
 */
export async function storePicture(
  client: MongoClient,
  db: Db,
  picture: { contentType: PictureType; data: Buffer },
  uploaderId: string,
  lost: () => boolean,
): Promise<ModelPictureDocument | null> {
  const id = new ObjectId();
  const doc: ModelPictureDocument = {
    _id: id.toHexString(),
    contentType: picture.contentType,
    bytes: picture.data.length,
    sha256: createHash('sha256').update(picture.data).digest('hex'),
    uploaderId,
    created: new Date(),
    modelId: null,
  };
  await pipeline(Readable.from([picture.data]), picturesBucket(db).openUploadStreamWithId(id, doc._id));
  const uploaders = db.collection<{ _id: string; stores: number }>(PICTURE_UPLOADERS_COLLECTION);
  const session = client.startSession();
  let inserted = false;
  try {
    await session.withTransaction(async () => {
      inserted = false;
      await uploaders.updateOne({ _id: uploaderId }, { $inc: { stores: 1 } }, { upsert: true, session });
      if ((await unusedPicturesOf(db, uploaderId, session)) >= MAX_UNUSED_PICTURES_PER_UPLOADER) return;
      if (lost()) throw new RequestLostError();
      await picturesCollection(db).insertOne(doc, { session });
      inserted = true;
    });
  } catch (e) {
    // After an unknown result the record may be there: the bytes stay, the cleanup removes a file without a record.
    if (!isCommitUnknown(e)) await deletePictureFiles(db, [doc._id]);
    throw e;
  } finally {
    await session.endSession();
  }
  if (!inserted) await deletePictureFiles(db, [doc._id]);
  return inserted ? doc : null;
}

/**
 * In the model save's transaction: the caller's own unused picture now belongs to `modelId`. Null for any other id
 * (unknown, someone else's, already used), so a picture is used once.
 */
export async function takePicture(
  db: Db,
  session: ClientSession,
  pictureId: string,
  uploaderId: string,
  modelId: string,
): Promise<ModelPicture | null> {
  const taken = await picturesCollection(db).findOneAndUpdate(
    { _id: pictureId, uploaderId, modelId: null },
    { $set: { modelId } },
    { session },
  );
  return taken === null ? null : { id: taken._id, sha256: taken.sha256 };
}

/** The picture of files that were not processed goes back to the unused ones. */
export async function releasePicture(db: Db, session: ClientSession, pictureId: string): Promise<void> {
  await picturesCollection(db).updateOne({ _id: pictureId }, { $set: { modelId: null } }, { session });
}

/** Removes the record of a replaced picture; its bytes go after the commit (deletePictureFiles). */
export async function removePicture(db: Db, session: ClientSession, pictureId: string): Promise<void> {
  await picturesCollection(db).deleteOne({ _id: pictureId }, { session });
}

/** Removes every record of a deleted model; returns their ids for deletePictureFiles. */
export async function removeModelPictures(db: Db, session: ClientSession, modelId: string): Promise<string[]> {
  const pictures = picturesCollection(db);
  const found = await pictures.find({ modelId }, { projection: { _id: 1 }, session }).toArray();
  await pictures.deleteMany({ modelId }, { session });
  return found.map((p) => p._id);
}

/** Best effort: a file that could not be deleted has no record any more, so the cleanup removes it. */
export async function deletePictureFiles(db: Db, ids: readonly string[]): Promise<void> {
  await deleteFiles(db, ids, async (from, id) => {
    await picturesBucket(from).delete(id);
    return true;
  });
}
