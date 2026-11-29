// The file tree of a model (model.yaml `InputFileDesc`, ADR 0005 R30): rules the server enforces on createModel /
// updateModel and the upload form checks before sending.
//   MOD-001  the root is the 3D model;
//   FILE-013 exactly one model file; textures and background JPEG/PNG; areas CSV; CSV only under a texture;
//   FILE-002 a file named in two branches is stored once (one stored id);
//   FILE-003 a node naming an unknown upload is refused with its name (UPLOAD_UNKNOWN);
//   FILE-004 a file that is its own ancestor is refused (cycle);
//   FILE-005 nodes at most at depth 8.
import { TYPES_FOR_ROLE } from './classify.js';
import {
  MAX_TREE_DEPTH,
  type FileFinding,
  type FileSenseType,
  type InputFileDesc,
  type UploadedFileType,
} from './types.js';

/** What the checker knows about an upload. `undefined` from the lookup = unknown, foreign or already used. */
export interface UploadFacts {
  readonly fileType: UploadedFileType;
  readonly fileName: string;
}

/** Roles that may sit directly under a role. */
const CHILDREN: Readonly<Record<FileSenseType, readonly FileSenseType[]>> = {
  MODEL: ['MAIN_TEXTURE', 'OTHER_TEXTURE', 'BACKGROUND_IMAGE'],
  MAIN_TEXTURE: ['CSV_FILE'],
  OTHER_TEXTURE: ['CSV_FILE'],
  CSV_FILE: [],
  BACKGROUND_IMAGE: [],
};

/** Every distinct upload id of the tree (FILE-002: a shared file counts once). */
export function uploadIdsOf(tree: InputFileDesc): string[] {
  const ids = new Set<string>();
  const walk = (node: InputFileDesc, depth: number) => {
    ids.add(node.uploadId);
    if (depth > MAX_TREE_DEPTH + 1) return; // a deeper tree is refused by checkFileTree; do not recurse forever
    for (const child of node.relatedFiles ?? []) walk(child, depth + 1);
  };
  walk(tree, 0);
  return [...ids];
}

/**
 * Checks the tree against the rules above. Returns error findings with a JSON pointer relative to `basePointer`
 * (`/files`). An empty array = the tree is fine.
 */
export function checkFileTree(
  tree: InputFileDesc,
  lookup: (uploadId: string) => UploadFacts | undefined,
  basePointer = '/files',
): FileFinding[] {
  const findings: FileFinding[] = [];
  const error = (code: string, pointer: string, params?: Record<string, string | number>) =>
    findings.push({ code, severity: 'error', pointer, ...(params === undefined ? {} : { params }) });
  if (tree.fileSenseType !== 'MODEL') error('ROOT_NOT_MODEL', `${basePointer}/fileSenseType`);

  let models = 0;
  const walk = (node: InputFileDesc, pointer: string, ancestors: readonly string[], parent: FileSenseType | null) => {
    const depth = ancestors.length;
    if (depth > MAX_TREE_DEPTH) return void error('TREE_TOO_DEEP', pointer, { max: MAX_TREE_DEPTH });
    if (ancestors.includes(node.uploadId)) return void error('TREE_CYCLE', pointer);
    if (node.fileSenseType === 'MODEL') models++;
    if (parent !== null && !CHILDREN[parent].includes(node.fileSenseType))
      error('FILE_ROLE_MISPLACED', `${pointer}/fileSenseType`, { role: node.fileSenseType, parent });
    const facts = lookup(node.uploadId);
    if (facts === undefined) error('UPLOAD_UNKNOWN', `${pointer}/uploadId`, { name: node.name ?? node.uploadId });
    else if (!(TYPES_FOR_ROLE[node.fileSenseType] as readonly string[]).includes(facts.fileType))
      error('FILE_ROLE_TYPE_MISMATCH', `${pointer}/fileSenseType`, {
        role: node.fileSenseType,
        fileType: facts.fileType,
        fileName: facts.fileName,
      });
    (node.relatedFiles ?? []).forEach((child, i) =>
      walk(child, `${pointer}/relatedFiles/${i}`, [...ancestors, node.uploadId], node.fileSenseType),
    );
  };
  walk(tree, basePointer, [], null);
  if (models > 1) error('MODEL_FILE_COUNT', basePointer, { count: models });
  return findings;
}

/** At most one main texture under the model (MOD-002 takes the first); a second one is a form bug, refused. */
export function checkMainTexture(tree: InputFileDesc, basePointer = '/files'): FileFinding[] {
  const mains = (tree.relatedFiles ?? []).filter((n) => n.fileSenseType === 'MAIN_TEXTURE').length;
  return mains > 1
    ? [{ code: 'MAIN_TEXTURE_COUNT', severity: 'error', pointer: basePointer, params: { count: mains } }]
    : [];
}
