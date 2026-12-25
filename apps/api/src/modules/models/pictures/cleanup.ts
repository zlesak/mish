import { ObjectId, type GridFSFile } from 'mongodb';
import type { CleanupTask } from '@mish/service-kit';
import { PICTURES_BUCKET, UNUSED_PICTURE_TTL_MS } from './picture';
import { deletePictureFiles, picturesCollection } from './picture-store';

export const PICTURE_CLEANUP = 'models.unused-pictures';
/** A GridFS file without a record younger than this may still be between its upload and its record (one request). */
const ORPHAN_MS = 3600_000;

/**
 * FILE-034: deletes pictures no model took within 24 h of their upload, and GridFS files or chunks without a record (a
 * crash, a failed delete after a switch). The record goes first, in one delete that still requires the picture unused:
 * a save that takes it meanwhile either wins or then answers UPLOAD_UNKNOWN.
 */
export function pictureCleanupTask(now: () => Date = () => new Date()): CleanupTask {
  return {
    name: PICTURE_CLEANUP,
    async run({ db, signal }) {
      let removed = 0;
      const pictures = picturesCollection(db);
      const unused = { modelId: null, created: { $lt: new Date(now().getTime() - UNUSED_PICTURE_TTL_MS) } };
      for await (const { _id } of pictures.find(unused, { projection: { _id: 1 } })) {
        if (signal.aborted) return removed;
        if ((await pictures.deleteOne({ _id, ...unused })).deletedCount === 0) continue;
        await deletePictureFiles(db, [_id]);
        removed++;
      }
      const files = db.collection<GridFSFile>(`${PICTURES_BUCKET}.files`);
      const old = new Date(now().getTime() - ORPHAN_MS);
      for await (const f of files.find({ uploadDate: { $lt: old } }, { projection: { _id: 1 } })) {
        if (signal.aborted) return removed;
        const id = (f._id as ObjectId).toHexString();
        if ((await pictures.countDocuments({ _id: id }, { limit: 1 })) > 0) continue;
        await deletePictureFiles(db, [id]);
        removed++;
      }
      const chunks = db.collection<{ files_id: ObjectId }>(`${PICTURES_BUCKET}.chunks`);
      const oldId = ObjectId.createFromTime(Math.floor(old.getTime() / 1000));
      for (const fileId of await chunks.distinct('files_id', { files_id: { $lt: oldId } })) {
        if (signal.aborted) return removed;
        if ((await files.countDocuments({ _id: fileId }, { limit: 1 })) > 0) continue;
        await chunks.deleteMany({ files_id: fileId });
        removed++;
      }
      return removed;
    },
  };
}
