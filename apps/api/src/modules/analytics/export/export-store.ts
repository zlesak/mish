import { GridFSBucket, ObjectId, type Db, type GridFSFile } from 'mongodb';

/**
 * Files of the research export (ADR 0008 R80, AN-063): the GridFS bucket `analytics_exports` of the `analytics` module.
 * AR-02 names collections by the module prefix: the bucket's collections `analytics_exports.files` / `.chunks` carry
 * `analytics_`, like `models_files` and `chapters_import_files`, and `infra/backup/restore.sh --module analytics`
 * restores them with the module (`analytics_*`). A file lives 24 h after it was written (download only by the
 * initiator), then the cleanup (cleanup.ts) removes it.
 */
export const EXPORTS_BUCKET = 'analytics_exports';
export const EXPORT_TTL_MS = 24 * 3600_000;

export interface ExportFileMetadata {
  readonly operationId: string;
}

export const exportsBucket = (db: Db): GridFSBucket => new GridFSBucket(db, { bucketName: EXPORTS_BUCKET });
export const exportFiles = (db: Db) => db.collection<GridFSFile>(`${EXPORTS_BUCKET}.files`);

/** Deletes a file and its chunks; a file that is already gone is fine (cleanup and job may race). */
export async function deleteExportFile(db: Db, id: ObjectId): Promise<void> {
  try {
    await exportsBucket(db).delete(id);
  } catch (e) {
    if (!(e instanceof Error && /File not found/i.test(e.message))) throw e;
  }
}

/** `mish-xapi-<yyyy-mm-dd>.ndjson` (analytics.yaml downloadLearningExport) – the day the export was started. */
export const exportFileName = (started: Date): string => `mish-xapi-${started.toISOString().slice(0, 10)}.ndjson`;

/** The download route of an export (served under /api). */
export const exportFileLocation = (operationId: string): string => `/api/analytics/exports/${operationId}/file`;

export const isObjectIdHex = (value: string): boolean => /^[0-9a-f]{24}$/.test(value);
