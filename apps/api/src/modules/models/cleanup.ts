import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ObjectId, type GridFSFile } from 'mongodb';
import { CleanupRegistry, type CleanupTask } from '@mish/service-kit';
import { deleteFile } from './file-store';
import { FILES_BUCKET, MODELS_COLLECTION, UPLOADS_COLLECTION, type ModelDocument, type UploadDocument } from './model';

export const ORPHAN_CLEANUP = 'models.orphan-files';
/** A GridFS file younger than this may still be in the middle of an upload request. */
const IN_FLIGHT_MS = 6 * 3600_000;

/**
 * AS-06, MOD-008: every multi-step write of the module orders its steps so that a crash leaves at most files nobody
 * refers to; this task removes them. Safe to repeat (FILE-008: a missing file is skipped).
 *  1. uploads no model uses, past their expiresAt (released old trees have expiresAt 0);
 *  2. uploads reserved for a model that no longer exists and whose processing is over;
 *  3. GridFS files without an upload document (a crash between storing the stream and recording it), when old enough
 *     not to be an upload in progress.
 */
export function orphanCleanupTask(now: () => Date = () => new Date()): CleanupTask {
  return {
    name: ORPHAN_CLEANUP,
    async run({ db, signal }) {
      let removed = 0;
      const uploads = db.collection<UploadDocument>(UPLOADS_COLLECTION);
      const remove = async (id: ObjectId) => {
        await deleteFile(db, id);
        await uploads.deleteOne({ _id: id });
        removed++;
      };
      for await (const u of uploads.find({ modelId: null, expiresAt: { $lt: now() } })) {
        if (signal.aborted) return removed;
        // Conditional: a model may have reserved it between the find and now.
        const gone = await uploads.findOneAndDelete({ _id: u._id, modelId: null });
        if (gone !== null) {
          await deleteFile(db, u._id);
          removed++;
        }
      }
      const reservedFor = await uploads.distinct('modelId', { modelId: { $ne: null } });
      const oids = reservedFor.filter((m): m is string => /^[0-9a-f]{24}$/i.test(m ?? '')).map((m) => new ObjectId(m));
      const alive = new Set(
        (
          await db
            .collection<ModelDocument>(MODELS_COLLECTION)
            .find({ _id: { $in: oids } }, { projection: { _id: 1 } })
            .toArray()
        ).map((m) => m._id.toHexString()),
      );
      for (const modelId of reservedFor) {
        if (signal.aborted) return removed;
        if (modelId === null || alive.has(modelId)) continue;
        for await (const u of uploads.find({ modelId })) await remove(u._id);
      }
      const files = db.collection<GridFSFile>(`${FILES_BUCKET}.files`);
      const cutoff = new Date(now().getTime() - IN_FLIGHT_MS);
      for await (const f of files.find({ uploadDate: { $lt: cutoff } }, { projection: { _id: 1 } })) {
        if (signal.aborted) return removed;
        if ((await uploads.countDocuments({ _id: f._id as ObjectId }, { limit: 1 })) === 0) {
          await deleteFile(db, f._id as ObjectId);
          removed++;
        }
      }
      // 4. Chunks without a file document: a stream cut before GridFS wrote its `.files` entry (a crash or an abort
      //    that slipped past the stream's own cleanup, DEVCR MAJOR-1). The file id is the ObjectId made when the
      //    upload started, so its time says how old the upload is; younger than IN_FLIGHT may still be streaming
      //    (uploads are cut after MODEL_UPLOAD_MAX_DURATION_S, well below it).
      const chunkIds = await db
        .collection<{ files_id: ObjectId }>(`${FILES_BUCKET}.chunks`)
        .distinct('files_id', { files_id: { $lt: ObjectId.createFromTime(Math.floor(cutoff.getTime() / 1000)) } });
      for (const fileId of chunkIds) {
        if (signal.aborted) return removed;
        if ((await files.countDocuments({ _id: fileId }, { limit: 1 })) > 0) continue;
        if ((await uploads.countDocuments({ _id: fileId }, { limit: 1 })) > 0) continue;
        await db.collection(`${FILES_BUCKET}.chunks`).deleteMany({ files_id: fileId });
        removed++;
      }
      return removed;
    },
  };
}

@Injectable()
export class ModelsCleanup implements OnModuleInit {
  constructor(private readonly registry: CleanupRegistry) {}
  onModuleInit(): void {
    this.registry.register(orphanCleanupTask());
  }
}
