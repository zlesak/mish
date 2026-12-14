import { uploadFile } from '@mish/api-client';
import type { Operation } from '@mish/api-client/operations';

/** chapter.yaml `importChapterFromMoodle`. */
export const IMPORT_URL = '/api/chapters/imports/moodle';

/** PV-12 (R93): an import into the existing chapter `chapterId`, over the version the teacher saw. */
export interface ImportTarget {
  chapterId: string;
  version: number;
  mode: 'replace' | 'append';
}

export interface StartImport {
  file: File;
  /** A new chapter's main model, or the existing chapter it goes into (exactly one). */
  into: { mainModelId: string } | ImportTarget;
  /** One key per chosen file, kept for every repeat (OPS-006): a re-login retry never imports twice. */
  idempotencyKey: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

/**
 * Uploads the Moodle ZIP with progress and returns the started operation (202). The model or the target goes first in
 * the form (D1: the server streams the archive and reads only fields before it).
 */
export function startImport({ file, into, idempotencyKey, onProgress, signal }: StartImport): Promise<Operation> {
  return uploadFile<Operation>({
    url: IMPORT_URL,
    file,
    fileName: file.name,
    fields:
      'mainModelId' in into
        ? { mainModelId: into.mainModelId }
        : { targetChapterId: into.chapterId, targetVersion: String(into.version), mode: into.mode },
    headers: { 'Idempotency-Key': idempotencyKey },
    ...(onProgress
      ? { onProgress: (sent: number, total: number) => onProgress(total > 0 ? Math.round((sent / total) * 100) : 0) }
      : {}),
    ...(signal ? { signal } : {}),
  });
}
