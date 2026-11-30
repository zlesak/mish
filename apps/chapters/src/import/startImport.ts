import { uploadFile } from '@mish/api-client';
import type { Operation } from '@mish/api-client/operations';

/** chapter.yaml `importChapterFromMoodle`. */
export const IMPORT_URL = '/api/chapters/imports/moodle';

export interface StartImport {
  file: File;
  mainModelId: string;
  /** One key per chosen file, kept for every repeat (OPS-006): a re-login retry never imports twice. */
  idempotencyKey: string;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

/**
 * Uploads the Moodle ZIP with progress and returns the started operation (202). The model goes first in the form (D1:
 * the server streams the archive and reads only fields before it).
 */
export function startImport({
  file,
  mainModelId,
  idempotencyKey,
  onProgress,
  signal,
}: StartImport): Promise<Operation> {
  return uploadFile<Operation>({
    url: IMPORT_URL,
    file,
    fileName: file.name,
    fields: { mainModelId },
    headers: { 'Idempotency-Key': idempotencyKey },
    ...(onProgress
      ? { onProgress: (sent: number, total: number) => onProgress(total > 0 ? Math.round((sent / total) * 100) : 0) }
      : {}),
    ...(signal ? { signal } : {}),
  });
}
