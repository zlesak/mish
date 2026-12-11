import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ObjectId } from 'mongodb';
import { CleanupRegistry, type CleanupTask } from '@mish/service-kit';
import { OperationsService } from '../../operations';
import { deleteExportFile, EXPORT_TTL_MS, EXPORTS_BUCKET, exportFiles, type ExportFileMetadata } from './export-store';

export const EXPORT_CLEANUP = 'analytics.exports';
/**
 * A file younger than this may belong to a job that is still writing or about to commit its result (the job's timeout
 * is 30 min, export.service.ts); older files of an operation that did not end with them are leftovers.
 */
const IN_FLIGHT_MS = 3600_000;

/**
 * AN-063, S10 (AS-06): an export file is downloadable for 24 h after it was written, then removed. Also removes what a
 * failed, cancelled or crashed run left behind: files whose operation is gone, failed, or succeeded with another file
 * (an earlier attempt), and chunks without a file (a stream cut by a crash; GridFS writes the file document last).
 */
export function exportCleanupTask(operations: OperationsService, now: () => Date = () => new Date()): CleanupTask {
  return {
    name: EXPORT_CLEANUP,
    async run({ db, signal }) {
      let removed = 0;
      const t = now().getTime();
      const files = exportFiles(db);
      // The download stops at expiresAt = uploadDate + 24 h (export.controller.ts); this removes the bytes.
      for await (const f of files.find(
        { uploadDate: { $lte: new Date(t - EXPORT_TTL_MS) } },
        { projection: { _id: 1 } },
      )) {
        if (signal.aborted) return removed;
        await deleteExportFile(db, f._id as ObjectId);
        removed++;
      }
      for await (const f of files.find({ uploadDate: { $lt: new Date(t - IN_FLIGHT_MS) } })) {
        if (signal.aborted) return removed;
        const op = await operations.get((f.metadata as ExportFileMetadata | undefined)?.operationId ?? '');
        if (op !== null && (op.state === 'queued' || op.state === 'running')) continue;
        const current = op?.state === 'succeeded' && op.resource?.id === (f._id as ObjectId).toHexString();
        if (current) continue;
        await deleteExportFile(db, f._id as ObjectId);
        removed++;
      }
      const chunks = db.collection<{ files_id: ObjectId }>(`${EXPORTS_BUCKET}.chunks`);
      const old = ObjectId.createFromTime(Math.floor((t - IN_FLIGHT_MS) / 1000));
      for (const fileId of await chunks.distinct('files_id', { files_id: { $lt: old } })) {
        if (signal.aborted) return removed;
        if ((await files.countDocuments({ _id: fileId }, { limit: 1 })) > 0) continue;
        await chunks.deleteMany({ files_id: fileId });
        removed++;
      }
      return removed;
    },
  };
}

@Injectable()
export class ExportCleanup implements OnModuleInit {
  constructor(
    private readonly registry: CleanupRegistry,
    private readonly operations: OperationsService,
  ) {}
  onModuleInit(): void {
    this.registry.register(exportCleanupTask(this.operations));
  }
}
