// Shapes shared by the upload form (M2-7) and the models module (M2-4); they mirror docs/api/model.yaml and common.yaml.

/** Role of a file in a model's file tree (model.yaml `FileSenseType`). */
export type FileSenseType = 'MODEL' | 'MAIN_TEXTURE' | 'OTHER_TEXTURE' | 'CSV_FILE' | 'BACKGROUND_IMAGE';

/** Type of an uploaded file found from its content, never its name (common.yaml `UploadedFileType`, #44). */
export type UploadedFileType = 'glb' | 'obj' | 'jpeg' | 'png' | 'csv';

/** A node of the tree sent with createModel / updateModel (model.yaml `InputFileDesc`). */
export interface InputFileDesc {
  readonly uploadId: string;
  readonly name?: string | null;
  readonly fileSenseType: FileSenseType;
  readonly relatedFiles?: readonly InputFileDesc[];
  /** A new texture only: the file of the model's current tree it stands in for (MOD-029). */
  readonly replacesUploadId?: string;
}

/** A stored node (model.yaml `ModelFile`): `id` is the stored file's id. */
export interface ModelFileNode {
  readonly id: string;
  readonly name: string | null;
  readonly senseType: FileSenseType;
  readonly relatedFiles: readonly ModelFileNode[];
  /** Bytes of the stored file (#244: the edit form shows it); absent on trees stored before v1.1. */
  readonly size?: number;
}

/** A problem with one file or node: a stable code (the UI text comes from the catalog), where, and params. */
export interface FileFinding {
  readonly code: string;
  readonly severity: 'error' | 'warning';
  /** JSON pointer into the request body for tree findings (`/files/relatedFiles/0`). */
  readonly pointer?: string;
  readonly params?: Readonly<Record<string, string | number>>;
}

/** 150 MB per file (docs/nfr.md, model.yaml uploadModelFile). */
export const MAX_FILE_BYTES = 150 * 1024 * 1024;
/** An areas CSV is a few hundred bytes (colour;name per line); its text is stored in the model document (R38). */
export const MAX_CSV_BYTES = 1024 * 1024;
/** FILE-005: nodes at most at depth 8, the root has depth 0. */
export const MAX_TREE_DEPTH = 8;
