// Download addresses of model files. v1 serves a file under its model (`downloadModelFile`,
// GET /api/models/{modelId}/files/{fileId}, FILE-019): the address replaces the old /api/model/download/{id}
// (FILE-020, FILE-021 keep their meaning: an id that could leave the path is refused, the id is read back out of an
// address). FILE-014: ids are A–Z a–z 0–9 _ - only.

export const FILE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const isFileId = (id: unknown): id is string => typeof id === 'string' && FILE_ID.test(id);

/** FILE-020: the address of a stored file; an id that could escape the path throws. */
export function modelFileUrl(modelId: string, fileId: string): string {
  if (!isFileId(modelId) || !isFileId(fileId)) throw new Error('not a stored file id');
  return `/api/models/${modelId}/files/${fileId}`;
}

const PATH = /\/api\/models\/([^/?#]+)\/files\/([^/?#]*)/;

/** FILE-021: model and file id out of an address (absolute or relative); null for anything else. */
export function fileRefFromUrl(url: string): { readonly modelId: string; readonly fileId: string } | null {
  const m = PATH.exec(url);
  if (m === null || !isFileId(m[1]) || !isFileId(m[2])) return null;
  return { modelId: m[1], fileId: m[2] };
}
