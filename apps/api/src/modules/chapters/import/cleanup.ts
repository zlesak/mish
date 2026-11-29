import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ObjectId, type GridFSFile } from 'mongodb';
import { CleanupRegistry, type CleanupTask } from '@mish/service-kit';
import { OperationsService } from '../../operations';
import { deleteArchive, IMPORT_FILES_BUCKET, IMPORTS_COLLECTION, type ImportDocument } from './import-store';

export const IMPORT_CLEANUP = 'chapters.import-archives';
/** A GridFS file younger than this may still be in the middle of an upload request (uploads are cut after 1 h). */
const IN_FLIGHT_MS = 6 * 3600_000;
/** How long a finished import record stays, so a repeat with the same Idempotency-Key gets the same operation. */
const KEEP_RECORD_MS = 24 * 3600_000;

/**
 * AS-06: a Moodle archive is needed only while its import runs. The job deletes it; this task removes what a crash
 * left behind: archives of imports whose operation is over (or gone), archives without a record (a crash between
 * storing and recording, or chunks of a cut stream), and finished records past the idempotency window.
 */
export function importCleanupTask(operations: OperationsService, now: () => Date = () => new Date()): CleanupTask {
  return {
    name: IMPORT_CLEANUP,
    async run({ db, signal }) {
      let removed = 0;
      const imports = db.collection<ImportDocument>(IMPORTS_COLLECTION);
      const inFlight = new Date(now().getTime() - IN_FLIGHT_MS);
      for await (const doc of imports.find({ state: 'stored', created: { $lt: inFlight } })) {
        if (signal.aborted) return removed;
        const op = await operations.get(doc.operationId);
        if (op !== null && (op.state === 'queued' || op.state === 'running')) continue;
        await deleteArchive(db, doc._id);
        await imports.updateOne({ _id: doc._id }, { $set: { state: 'done' } });
        removed++;
      }
      const done = await imports.deleteMany({
        state: 'done',
        created: { $lt: new Date(now().getTime() - KEEP_RECORD_MS) },
      });
      removed += done.deletedCount;
      const files = db.collection<GridFSFile>(`${IMPORT_FILES_BUCKET}.files`);
      for await (const f of files.find({ uploadDate: { $lt: inFlight } }, { projection: { _id: 1 } })) {
        if (signal.aborted) return removed;
        const record = await imports.findOne({ _id: f._id as ObjectId }, { projection: { state: 1 } });
        if (record === null || record.state === 'done') {
          await deleteArchive(db, f._id as ObjectId);
          removed++;
        }
      }
      const chunks = db.collection<{ files_id: ObjectId }>(`${IMPORT_FILES_BUCKET}.chunks`);
      const old = ObjectId.createFromTime(Math.floor(inFlight.getTime() / 1000));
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
export class ImportCleanup implements OnModuleInit {
  constructor(
    private readonly registry: CleanupRegistry,
    private readonly operations: OperationsService,
  ) {}
  onModuleInit(): void {
    this.registry.register(importCleanupTask(this.operations));
  }
}
