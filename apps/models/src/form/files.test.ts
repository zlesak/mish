import { describe, expect, it } from 'vitest';
import type { UploadedFileType } from '@mish/model-files';
import type { LocalCheck } from './checks';
import { buildTree, conflictFor, defaultLabel, formFindings, type EntryStatus, type FileEntry } from './files';

let n = 0;
function entry(
  name: string,
  type: UploadedFileType | null,
  extra: Omit<Partial<FileEntry>, 'check'> & { check?: Partial<LocalCheck> } = {},
): FileEntry {
  n++;
  const { check, ...rest } = extra;
  return {
    key: `k${n}`,
    file: { name, size: 10, slice: () => new Blob() },
    check: { type, errors: [], warnings: [], ...check },
    status: 'clean' as EntryStatus,
    progress: 100,
    uploadId: `u-${name}`,
    idempotencyKey: `i${n}`,
    label: defaultLabel(name),
    ...rest,
  };
}
const codes = (list: readonly { code: string }[]) => list.map((f) => f.code);

describe('conflicts of a dropped file (board MStavy2)', () => {
  it('a second model file asks Nahradit / Ponechat', () => {
    const existing = entry('femur.obj', 'obj');
    expect(conflictFor([existing], entry('tibia.glb', 'glb'), 'undecided')).toEqual({ kind: 'second-model', existing });
  });

  it('a file of the same name (any case) asks too', () => {
    const existing = entry('femur.jpg', 'jpeg');
    expect(conflictFor([existing], entry('FEMUR.JPG', 'jpeg'), 'undecided')?.kind).toBe('duplicate');
  });

  it('an image next to a GLB with its own texture asks once what to do', () => {
    const model = entry('femur.glb', 'glb', { check: { embeddedTextures: 1 } });
    expect(conflictFor([model], entry('upony.jpg', 'jpeg'), 'undecided')).toEqual({
      kind: 'glb-textures',
      model,
      embedded: 1,
    });
    expect(conflictFor([model], entry('upony.jpg', 'jpeg'), 'additional')).toBeUndefined();
    expect(conflictFor([entry('femur.glb', 'glb')], entry('upony.jpg', 'jpeg'), 'undecided')).toBeUndefined();
  });

  it('a refused file or a refused model never conflicts', () => {
    const invalid = entry('femur.obj', 'obj', { status: 'invalid' });
    expect(conflictFor([invalid], entry('tibia.obj', 'obj'), 'undecided')).toBeUndefined();
    const bad = entry('x.obj', 'obj', { check: { errors: [{ code: 'FILE_EMPTY', severity: 'error' }] } });
    expect(conflictFor([entry('femur.obj', 'obj')], bad, 'undecided')).toBeUndefined();
  });
});

describe('the file tree for createModel (FILE-012, FILE-013)', () => {
  it('model → main texture, other texture with its CSV paired by base name, texture names for students', () => {
    const files = [
      entry('femur.obj', 'obj'),
      entry('povrch.jpg', 'jpeg', { label: 'Povrch kosti' }),
      entry('detail.csv', 'csv'),
      entry('detail.jpg', 'jpeg', { label: 'Úpony svalů' }),
    ];
    expect(buildTree(files, 'undecided')).toEqual({
      tree: {
        uploadId: 'u-femur.obj',
        name: 'femur.obj',
        fileSenseType: 'MODEL',
        relatedFiles: [
          { uploadId: 'u-povrch.jpg', name: 'Povrch kosti', fileSenseType: 'MAIN_TEXTURE', relatedFiles: [] },
          {
            uploadId: 'u-detail.jpg',
            name: 'Úpony svalů',
            fileSenseType: 'OTHER_TEXTURE',
            relatedFiles: [
              { uploadId: 'u-detail.csv', name: 'detail.csv', fileSenseType: 'CSV_FILE', relatedFiles: [] },
            ],
          },
        ],
      },
      unplaced: [],
    });
  });

  it('only clean files go into the tree', () => {
    const tree = buildTree(
      [entry('femur.obj', 'obj'), entry('a.jpg', 'jpeg', { status: 'checking' })],
      'undecided',
    ).tree;
    expect(tree?.relatedFiles).toEqual([]);
  });

  it('GLB keeps its own texture: every image is an other texture and may have areas', () => {
    const files = [
      entry('femur.glb', 'glb', { check: { embeddedTextures: 1 } }),
      entry('upony.jpg', 'jpeg'),
      entry('upony.csv', 'csv'),
    ];
    const { tree, unplaced } = buildTree(files, 'additional');
    expect(unplaced).toEqual([]);
    expect(tree?.relatedFiles?.map((n) => [n.fileSenseType, n.relatedFiles?.length])).toEqual([['OTHER_TEXTURE', 1]]);
    expect(buildTree(files, 'replace').tree?.relatedFiles?.map((n) => n.fileSenseType)).toEqual(['MAIN_TEXTURE']);
  });
});

describe('the Kontrola panel (#46, mishappfrontend#75)', () => {
  const base = { name: 'Stehenní kost', mode: 'undecided' as const, hasStoredFiles: false };

  it('says what is missing: a name and a model file', () => {
    expect(codes(formFindings({ ...base, name: '  ', entries: [] }).errors)).toEqual([
      'FORM_NAME_MISSING',
      'FORM_MODEL_MISSING',
    ]);
  });

  it('an edit without new files needs no model file; with new files it does (they replace the whole set)', () => {
    expect(formFindings({ ...base, hasStoredFiles: true, entries: [] }).errors).toEqual([]);
    expect(codes(formFindings({ ...base, hasStoredFiles: true, entries: [entry('a.jpg', 'jpeg')] }).errors)).toEqual([
      'FORM_MODEL_MISSING',
    ]);
  });

  it('warnings of the colour check (#43) are warnings, never errors', () => {
    const colour = {
      code: 'AREA_COLOR_UNNAMED',
      severity: 'warning' as const,
      fileKey: 'k1',
      params: { color: '#ffe200' },
    };
    const result = formFindings({ ...base, entries: [entry('femur.obj', 'obj')], colorFindings: [colour] });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([colour]);
  });

  it('files still uploading or being checked block saving and are counted', () => {
    const result = formFindings({
      ...base,
      entries: [
        entry('femur.obj', 'obj'),
        entry('a.jpg', 'jpeg', { status: 'uploading' }),
        entry('b.jpg', 'jpeg', { status: 'checking' }),
      ],
    });
    expect(codes(result.errors)).toEqual(['FILE_UPLOADING', 'FILE_CHECKING']);
    expect(result.pending).toBe(2);
  });

  it('a blocked (malware), refused or interrupted file blocks saving until it is removed or retried', () => {
    const result = formFindings({
      ...base,
      entries: [
        entry('femur.obj', 'obj'),
        entry('eicar.jpg', 'jpeg', { status: 'blocked' }),
        entry('x.png', 'png', { status: 'rejected' }),
        entry('y.png', 'png', { status: 'interrupted' }),
      ],
    });
    expect(codes(result.errors)).toEqual(['FILE_BLOCKED', 'FILE_REJECTED', 'FILE_INTERRUPTED']);
    expect(result.errors[0]).toMatchObject({ fileName: 'eicar.jpg' });
  });

  it('local check errors and warnings of files are listed with their file', () => {
    const result = formFindings({
      ...base,
      entries: [
        entry('tibia.obj', 'obj', {
          check: { warnings: [{ code: 'OBJ_WITHOUT_TEXTURE_COORDS', severity: 'warning' }] },
        }),
        entry('bad.csv', 'csv', {
          status: 'invalid',
          check: { errors: [{ code: 'CSV_ROW_FORMAT', severity: 'error' }] },
        }),
      ],
    });
    expect(result.errors).toMatchObject([{ code: 'CSV_ROW_FORMAT', fileName: 'bad.csv' }]);
    expect(result.warnings).toMatchObject([{ code: 'OBJ_WITHOUT_TEXTURE_COORDS', fileName: 'tibia.obj' }]);
  });

  it('a CSV that belongs to no texture is an error; an other texture without CSV a warning', () => {
    const result = formFindings({
      ...base,
      entries: [
        entry('femur.obj', 'obj'),
        entry('povrch.jpg', 'jpeg'),
        entry('upony.jpg', 'jpeg'),
        entry('nic.csv', 'csv'),
      ],
    });
    expect(codes(result.errors)).toEqual(['UNPLACED_CSV_WITHOUT_TEXTURE']);
    expect(result.warnings).toMatchObject([{ code: 'TEXTURE_WITHOUT_AREAS', params: { texture: 'upony' } }]);
  });

  it('a complete model has no findings', () => {
    const result = formFindings({ ...base, entries: [entry('femur.obj', 'obj'), entry('povrch.jpg', 'jpeg')] });
    expect([result.errors, result.warnings]).toEqual([[], []]);
  });
});
