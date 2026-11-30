// The files of the upload form as data: their states, the conflicts a newly dropped file causes, the tree sent with
// createModel / updateModel (@mish/model-files assembleFileTree, FILE-012/013) and the findings of the Kontrola panel.
// Pure, so the rules have unit tests; ModelForm only renders them.
import { assembleFileTree, type FileFinding, type InputFileDesc, type UnplacedReason } from '@mish/model-files';
import type { LocalCheck, PickedFile } from './checks';

export type EntryStatus =
  /** Refused by the checks in the browser; never uploaded. */
  | 'invalid'
  | 'uploading'
  /** Uploaded; the server's `file-check` (antivirus, type) runs. */
  | 'checking'
  | 'clean'
  /** The antivirus found malware: the server deleted it (MALWARE_DETECTED, R31). */
  | 'blocked'
  /** The server refused it (type, size, empty). */
  | 'rejected'
  /** The upload broke off or its check could not be followed: "Zkusit znovu" uploads this one file again (R30). */
  | 'interrupted';

export interface FileEntry {
  readonly key: string;
  readonly file: PickedFile;
  readonly check: LocalCheck;
  readonly status: EntryStatus;
  /** 0–100 while uploading. */
  readonly progress: number;
  readonly uploadId?: string;
  /** The server's refusal (ApiError / Problem) for blocked, rejected and interrupted files. */
  readonly problem?: unknown;
  /** One key per file (uploadModelFile); a retry after an interruption gets a new one. */
  readonly idempotencyKey: string;
  /** Name of a texture for students (tree node `name`); defaults to the file name without its extension. */
  readonly label: string;
}

/** What to do with dropped images when the GLB carries its own textures (board MStavy2). */
export type GlbTextureMode = 'undecided' | 'replace' | 'additional';

const isModel = (entry: Pick<FileEntry, 'check'>) => entry.check.type === 'glb' || entry.check.type === 'obj';
const isImage = (entry: Pick<FileEntry, 'check'>) => entry.check.type === 'jpeg' || entry.check.type === 'png';
const usable = (entry: FileEntry) => entry.status !== 'invalid';

export const modelEntry = (entries: readonly FileEntry[]) => entries.find((e) => usable(e) && isModel(e));

export type Conflict =
  /** A second model file: replace the current one or keep it (FILE-013: exactly one). */
  | { kind: 'second-model'; existing: FileEntry }
  /** A file of the same name is already there. */
  | { kind: 'duplicate'; existing: FileEntry }
  /** Images next to a GLB that has its own textures: add them as other textures, or replace the embedded one. */
  | { kind: 'glb-textures'; model: FileEntry; embedded: number };

/** The conflict a newly checked file causes with the files already in the form, if any. */
export function conflictFor(
  entries: readonly FileEntry[],
  candidate: Pick<FileEntry, 'check' | 'file'>,
  mode: GlbTextureMode,
): Conflict | undefined {
  if (candidate.check.errors.length > 0) return undefined;
  const model = modelEntry(entries);
  if (isModel(candidate) && model) return { kind: 'second-model', existing: model };
  const same = entries.find((e) => usable(e) && e.file.name.toLowerCase() === candidate.file.name.toLowerCase());
  if (same) return { kind: 'duplicate', existing: same };
  if (mode !== 'undecided') return undefined;
  if (isImage(candidate) && model?.check.type === 'glb' && (model.check.embeddedTextures ?? 0) > 0)
    return { kind: 'glb-textures', model, embedded: model.check.embeddedTextures ?? 0 };
  return undefined;
}

/**
 * The tree for createModel / updateModel from the clean files, in the order they were added (the first image is the
 * main texture, FILE-012). With `additional` (GLB keeps its own textures) every image is an other texture and the
 * model's embedded texture stays its look.
 */
export function buildTree(
  entries: readonly FileEntry[],
  mode: GlbTextureMode,
): { tree: InputFileDesc | null; unplaced: { key: string; reason: UnplacedReason }[] } {
  const clean = entries.filter((e) => e.status === 'clean' && e.uploadId && e.check.type);
  const keyOf = new Map(clean.map((e) => [e.uploadId!, e.key]));
  const labelOf = new Map(clean.map((e) => [e.uploadId!, e.label]));
  const glbOwn = mode === 'additional' && modelEntry(clean)?.check.type === 'glb';
  // With the GLB's own texture kept, no image is the main texture: a placeholder heads the list for assembleFileTree
  // and is dropped from its result, so CSV pairing (no areas on the main texture) treats every image alike.
  const placeholder = '\u0000main';
  const files = clean.map((e) => ({ uploadId: e.uploadId!, fileName: e.file.name, fileType: e.check.type! }));
  const firstImage = files.findIndex((f) => f.fileType === 'jpeg' || f.fileType === 'png');
  if (glbOwn && firstImage >= 0)
    files.splice(firstImage, 0, { uploadId: placeholder, fileName: placeholder, fileType: 'png' });
  const { tree, unplaced } = assembleFileTree(files);
  const named = (node: InputFileDesc): InputFileDesc => ({
    ...node,
    name:
      node.fileSenseType === 'MAIN_TEXTURE' || node.fileSenseType === 'OTHER_TEXTURE'
        ? (labelOf.get(node.uploadId) ?? node.name)
        : node.name,
    relatedFiles: (node.relatedFiles ?? []).filter((child) => child.uploadId !== placeholder).map(named),
  });
  return {
    tree: tree ? named(tree) : null,
    unplaced: unplaced
      .filter((u) => u.uploadId !== placeholder)
      .map((u) => ({ key: keyOf.get(u.uploadId) ?? u.uploadId, reason: u.reason })),
  };
}

/** The tree in the generated client's (mutable) shape for createModel / updateModel. */
export interface ApiFileNode {
  uploadId: string;
  name?: string | null;
  fileSenseType: InputFileDesc['fileSenseType'];
  relatedFiles?: ApiFileNode[];
}

export const toApiTree = (node: InputFileDesc): ApiFileNode => ({
  uploadId: node.uploadId,
  ...(node.name === undefined ? {} : { name: node.name }),
  fileSenseType: node.fileSenseType,
  relatedFiles: (node.relatedFiles ?? []).map(toApiTree),
});

/** One line of the Kontrola panel: a finding with the file it is about (for "Přejít na soubor"). */
export interface FormFinding extends FileFinding {
  readonly fileKey?: string;
  readonly fileName?: string;
}

export interface FormState {
  readonly name: string;
  readonly entries: readonly FileEntry[];
  readonly mode: GlbTextureMode;
  /** Edit form: the model already has files, so new ones are optional (all or nothing: they replace the old set). */
  readonly hasStoredFiles: boolean;
  /** Warnings of the #43 colour check (texture mask against its areas CSV), computed in a worker. */
  readonly colorFindings?: readonly FormFinding[];
}

/**
 * What the Kontrola panel lists (#46, mishappfrontend#75: the form says what is missing). Errors keep the model from
 * being saved; warnings do not, but publishing asks about them first ("Publikovat model s upozorněními?").
 */
export function formFindings({ name, entries, mode, hasStoredFiles, colorFindings = [] }: FormState): {
  errors: FormFinding[];
  warnings: FormFinding[];
  pending: number;
} {
  const errors: FormFinding[] = [];
  const warnings: FormFinding[] = [];
  const about = (entry: FileEntry) => ({ fileKey: entry.key, fileName: entry.file.name });
  if (name.trim() === '') errors.push({ code: 'FORM_NAME_MISSING', severity: 'error' });
  const live = entries.filter(usable);
  if (!modelEntry(live) && (!hasStoredFiles || live.length > 0))
    errors.push({ code: 'FORM_MODEL_MISSING', severity: 'error' });
  let pending = 0;
  for (const entry of entries) {
    if (entry.status === 'invalid')
      for (const finding of entry.check.errors) errors.push({ ...finding, ...about(entry) });
    else if (entry.status === 'uploading' || entry.status === 'checking') {
      pending++;
      errors.push({
        code: entry.status === 'uploading' ? 'FILE_UPLOADING' : 'FILE_CHECKING',
        severity: 'error',
        ...about(entry),
      });
    } else if (entry.status === 'blocked') errors.push({ code: 'FILE_BLOCKED', severity: 'error', ...about(entry) });
    else if (entry.status === 'rejected' || entry.status === 'interrupted')
      errors.push({
        code: entry.status === 'rejected' ? 'FILE_REJECTED' : 'FILE_INTERRUPTED',
        severity: 'error',
        ...about(entry),
      });
    if (entry.status !== 'invalid')
      for (const finding of entry.check.warnings) warnings.push({ ...finding, ...about(entry) });
  }
  const { tree, unplaced } = buildTree(entries, mode);
  for (const { key, reason } of unplaced) {
    const entry = entries.find((e) => e.key === key);
    errors.push({ code: `UNPLACED_${reason}`, severity: 'error', ...(entry ? about(entry) : {}) });
  }
  // FILE-011: areas come from the other textures' CSV; one without it has no areas to pick (board MNahrani).
  for (const node of tree?.relatedFiles ?? [])
    if (node.fileSenseType === 'OTHER_TEXTURE' && (node.relatedFiles ?? []).length === 0) {
      const entry = entries.find((e) => e.uploadId === node.uploadId);
      if (entry)
        warnings.push({
          code: 'TEXTURE_WITHOUT_AREAS',
          severity: 'warning',
          params: { texture: entry.label },
          ...about(entry),
        });
    }
  warnings.push(...colorFindings);
  return { errors, warnings, pending };
}

/** Default student-facing name of a texture: its file name without the extension. */
export const defaultLabel = (fileName: string) => {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
};
