// The upload form's file placement (FILE-012, FILE-013): the teacher drops checked files in any order and the form
// builds the tree for createModel. Exactly one model file (GLB/OBJ, a second one is refused, not swapped in); the
// first image becomes the main texture, further images other textures; an areas CSV belongs to the texture with the
// same base name (`detail.csv` + `detail.jpg`), whichever came first; the main texture has no areas; anything else is
// not placed. The result says why a file was not placed, so the form can tell the teacher.
import { baseName } from './names.js';
import type { InputFileDesc, UploadedFileType } from './types.js';

export interface CheckedFile {
  readonly uploadId: string;
  readonly fileName: string;
  readonly fileType: UploadedFileType;
}

export type UnplacedReason = 'SECOND_MODEL' | 'CSV_WITHOUT_TEXTURE' | 'CSV_FOR_MAIN_TEXTURE' | 'SECOND_CSV';

export interface Assembly {
  /** null until a model file is among the files. */
  readonly tree: InputFileDesc | null;
  readonly unplaced: readonly {
    readonly uploadId: string;
    readonly fileName: string;
    readonly reason: UnplacedReason;
  }[];
}

export function assembleFileTree(files: readonly CheckedFile[]): Assembly {
  const unplaced: { uploadId: string; fileName: string; reason: UnplacedReason }[] = [];
  let model: CheckedFile | undefined;
  const textures: CheckedFile[] = [];
  const csvs: CheckedFile[] = [];
  for (const file of files) {
    if (file.fileType === 'glb' || file.fileType === 'obj') {
      if (model === undefined) model = file;
      else unplaced.push({ uploadId: file.uploadId, fileName: file.fileName, reason: 'SECOND_MODEL' });
    } else if (file.fileType === 'jpeg' || file.fileType === 'png') textures.push(file);
    else csvs.push(file);
  }
  const csvOf = new Map<string, CheckedFile>();
  for (const csv of csvs) {
    const key = baseName(csv.fileName);
    const texture = textures.find((t) => baseName(t.fileName) === key);
    if (texture === undefined)
      unplaced.push({ uploadId: csv.uploadId, fileName: csv.fileName, reason: 'CSV_WITHOUT_TEXTURE' });
    else if (texture === textures[0])
      unplaced.push({ uploadId: csv.uploadId, fileName: csv.fileName, reason: 'CSV_FOR_MAIN_TEXTURE' });
    else if (csvOf.has(texture.uploadId))
      unplaced.push({ uploadId: csv.uploadId, fileName: csv.fileName, reason: 'SECOND_CSV' });
    else csvOf.set(texture.uploadId, csv);
  }
  if (model === undefined) return { tree: null, unplaced };
  const node = (
    file: CheckedFile,
    role: InputFileDesc['fileSenseType'],
    children: InputFileDesc[] = [],
  ): InputFileDesc => ({
    uploadId: file.uploadId,
    name: file.fileName,
    fileSenseType: role,
    relatedFiles: children,
  });
  const tree = node(
    model,
    'MODEL',
    textures.map((t, i) => {
      const csv = csvOf.get(t.uploadId);
      return node(t, i === 0 ? 'MAIN_TEXTURE' : 'OTHER_TEXTURE', csv === undefined ? [] : [node(csv, 'CSV_FILE')]);
    }),
  );
  return { tree, unplaced };
}
