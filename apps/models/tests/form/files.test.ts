import { describe, expect, it } from 'vitest';
import type { UploadedFileType } from '@mish/model-files';
import type { LocalCheck } from '../../src/form/checks';
import {
  afterSave,
  buildTree,
  conflictFor,
  defaultLabel,
  defaultMainKey,
  failedNamesakes,
  formFindings,
  mainKeyFor,
  sameAsStored,
  storedEntries,
  toApiTree,
  toStoredTree,
  withReplacements,
  storedMode,
  type EntryStatus,
  type FileEntry,
} from '../../src/form/files';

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

  it('a file of the same name asks too when an accent is written apart from its letter (#924)', () => {
    const existing = entry('\u00dapony.jpg', 'jpeg');
    expect(conflictFor([existing], entry('u\u0301pony.jpg', 'jpeg'), 'undecided')?.kind).toBe('duplicate');
  });

  it('a picture named like a stored texture (the stored name has no extension) asks too', () => {
    const stored = storedEntries(storedFemur());
    const ask = (name: string, type: UploadedFileType) => conflictFor(stored, entry(name, type), 'undecided');
    for (const name of ['femur.1001-parts1.png', 'FEMUR.1001-PARTS1.jpg'])
      expect(ask(name, 'png')).toMatchObject({ kind: 'duplicate', existing: { key: 'stored-s-parts1' } });
    expect(ask('povrch.jpg', 'jpeg')).toMatchObject({ kind: 'duplicate', existing: { key: 'stored-s-main' } });
    expect(ask('femur.1001-parts2.png', 'png')).toBeUndefined();
    // Only a picture replaces a texture: an areas file of its name is its CSV's business.
    expect(ask('Povrch.csv', 'csv')).toBeUndefined();
  });

  it('the name of a stored texture matches whatever the spaces around it and the Unicode form', () => {
    const tree = storedFemur();
    tree.relatedFiles[1]!.name = ' Úpony svalů '.normalize('NFC');
    const stored = storedEntries(tree);
    for (const name of ['úpony svalů .png', 'Úpony svalů.png'.normalize('NFD')])
      expect(conflictFor(stored, entry(name, 'png'), 'undecided')).toMatchObject({
        existing: { key: 'stored-s-parts1' },
      });
  });

  it('a picture named like the uploaded file of a renamed stored texture asks too', () => {
    const tree = storedFemur();
    tree.relatedFiles[1]!.name = 'Svaly';
    const names = (id: string) => (id === 's-parts1' ? 'Oblasti.png' : undefined);
    const stored = storedEntries(tree, undefined, names);
    expect(conflictFor(stored, entry('oblasti.jpg', 'jpeg'), 'undecided')).toMatchObject({
      kind: 'duplicate',
      existing: { key: 'stored-s-parts1' },
    });
    expect(conflictFor(stored, entry('oblasti.csv', 'csv'), 'undecided')).toBeUndefined();
    // Two pictures uploaded under one name: neither is the obvious one, so nothing is offered.
    const twins = storedEntries(tree, undefined, () => 'oblasti.png');
    expect(conflictFor(twins, entry('oblasti.png', 'png'), 'undecided')).toBeUndefined();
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

  it('#244: an edit keeps its stored files as entries, so a model file is needed only when none is left', () => {
    const stored = storedEntries(storedFemur());
    expect(formFindings({ ...base, hasStoredFiles: true, entries: stored }).errors).toEqual([]);
    expect(
      codes(formFindings({ ...base, hasStoredFiles: true, entries: [...stored, entry('a.jpg', 'jpeg')] }).errors),
    ).toEqual([]);
    expect(codes(formFindings({ ...base, hasStoredFiles: true, entries: stored.slice(1) }).errors)).toEqual([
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

  it.each(['uploading', 'checking'] as const)(
    'while a file is %s, nothing that depends on other files is judged',
    (status) => {
      const colour = { code: 'AREA_COLOR_UNNAMED', severity: 'warning' as const, fileKey: 'k1' };
      const first = [entry('femur.obj', 'obj'), entry('povrch.jpg', 'jpeg'), entry('upony.jpg', 'jpeg')];
      const result = formFindings({
        ...base,
        entries: [...first, entry('cevy.csv', 'csv'), entry('cevy.jpg', 'jpeg', { status })],
        colorFindings: [colour],
      });
      expect(codes(result.errors)).toEqual([status === 'uploading' ? 'FILE_UPLOADING' : 'FILE_CHECKING']);
      expect(result.warnings).toEqual([]);
      // The last one done, what is really missing is said.
      const done = formFindings({ ...base, entries: [...first, entry('cevy.csv', 'csv')] });
      expect(codes(done.errors)).toEqual(['UNPLACED_CSV_WITHOUT_TEXTURE']);
      expect(codes(done.warnings)).toEqual(['TEXTURE_WITHOUT_AREAS']);
    },
  );

  it('a picked file not yet read may be the model: none is not said to be missing', () => {
    const picked = [{ key: 'p1', file: { name: 'femur.obj' } as File }];
    expect(codes(formFindings({ ...base, entries: [], picked }).errors)).toEqual(['FILE_CHECKING']);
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

  it('of two textures of one name the areas file belongs to the first, the other has none (#909)', () => {
    const result = formFindings({
      ...base,
      entries: [
        entry('femur.obj', 'obj'),
        entry('femur.png', 'png'),
        entry('upony.png', 'png'),
        entry('upony.jpg', 'jpeg'),
        entry('upony.csv', 'csv'),
      ],
    });
    expect(codes(result.warnings)).toEqual(['TEXTURE_WITHOUT_AREAS']);
  });

  it('a texture whose areas file was refused or is on its way is not said to have none (#909)', () => {
    const textures = [entry('femur.png', 'png'), entry('upony.png', 'png'), entry('cevy.png', 'png')];
    const refused = entry('upony.csv', 'csv', {
      status: 'invalid',
      check: { type: 'csv', errors: [{ code: 'CSV_ENCODING', severity: 'error' }], warnings: [] },
    });
    const { warnings } = formFindings({
      name: 'Femur',
      entries: [entry('femur.obj', 'obj'), ...textures, refused],
      mode: 'undecided',
      hasStoredFiles: false,
    });
    expect(warnings).toMatchObject([{ code: 'TEXTURE_WITHOUT_AREAS', params: { texture: 'cevy' } }]);
    const waiting = formFindings({
      name: 'Femur',
      entries: [entry('femur.obj', 'obj'), ...textures, entry('cevy.csv', 'csv', { status: 'uploading' }), refused],
      mode: 'undecided',
      hasStoredFiles: false,
    });
    expect(waiting.warnings).toEqual([]);
  });

  it('a complete model has no findings', () => {
    const result = formFindings({ ...base, entries: [entry('femur.obj', 'obj'), entry('povrch.jpg', 'jpeg')] });
    expect([result.errors, result.warnings]).toEqual([[], []]);
  });
});

// #241: the teacher chooses the main texture, whatever order the files came in.
describe('#241 main texture chosen by the teacher', () => {
  const femur = () => [
    entry('femur.obj', 'obj'),
    entry('femur.1001-parts1.jpg', 'jpeg'),
    entry('femur.1001-parts1.csv', 'csv'),
    entry('femur.1001.jpg', 'jpeg'),
    entry('femur.1001-parts2.jpg', 'jpeg'),
    entry('femur.1001-parts2.csv', 'csv'),
  ];

  it('the chosen texture is the main one, the others keep their CSVs, upload order does not matter', () => {
    const files = femur();
    const main = files[3]!;
    const { tree, unplaced } = buildTree(files, 'undecided', main.key);
    expect(unplaced).toEqual([]);
    expect(tree?.relatedFiles?.map((n) => [n.uploadId, n.fileSenseType, n.relatedFiles?.length])).toEqual([
      ['u-femur.1001.jpg', 'MAIN_TEXTURE', 0],
      ['u-femur.1001-parts1.jpg', 'OTHER_TEXTURE', 1],
      ['u-femur.1001-parts2.jpg', 'OTHER_TEXTURE', 1],
    ]);
  });

  it('without a choice the first image stays the main one (as before); an unknown key changes nothing', () => {
    const files = femur();
    expect(buildTree(files, 'undecided').unplaced.map((u) => u.reason)).toEqual(['CSV_FOR_MAIN_TEXTURE']);
    expect(buildTree(files, 'undecided', 'gone').tree).toEqual(buildTree(files, 'undecided').tree);
  });

  it('defaultMainKey: the stored main texture, else the first image', () => {
    const files = femur();
    expect(defaultMainKey(files)).toBe(files[1]!.key);
    const stored = storedEntries(storedFemur());
    expect(stored.find((e) => e.key === defaultMainKey(stored))?.file.name).toBe('Povrch');
  });
});

/** A stored tree as getModel returns it (`Model.model`): names are the texture labels, sizes in bytes. */
function storedFemur() {
  return {
    id: 's-obj',
    name: 'femur.obj',
    senseType: 'MODEL' as const,
    size: 2048,
    relatedFiles: [
      { id: 's-main', name: 'Povrch', senseType: 'MAIN_TEXTURE' as const, size: 300, relatedFiles: [] },
      {
        id: 's-parts1',
        name: 'femur.1001-parts1',
        senseType: 'OTHER_TEXTURE' as const,
        size: 400,
        relatedFiles: [{ id: 's-csv1', name: 'femur.1001-parts1.csv', senseType: 'CSV_FILE' as const, size: 50 }],
      },
    ],
  };
}

// #244: the files of the edited model are entries of the form like uploads; the tree is the result of both.
describe('#244 stored files in the edit form', () => {
  it('the stored tree becomes clean entries in their groups: ids, roles, labels, sizes, CSV areas', () => {
    const stored = storedEntries(storedFemur(), (csvId) => (csvId === 's-csv1' ? 26 : undefined));
    expect(stored.map((e) => [e.key, e.uploadId, e.status, e.check.type, e.file.name, e.file.size])).toEqual([
      ['stored-s-obj', 's-obj', 'clean', 'obj', 'femur.obj', 2048],
      ['stored-s-main', 's-main', 'clean', 'png', 'Povrch', 300],
      ['stored-s-parts1', 's-parts1', 'clean', 'png', 'femur.1001-parts1', 400],
      ['stored-s-csv1', 's-csv1', 'clean', 'csv', 'femur.1001-parts1.csv', 50],
    ]);
    expect(stored.every((e) => e.stored)).toBe(true);
    expect(stored[3]!.check.areas).toBe(26);
    expect(stored[2]!.label).toBe('femur.1001-parts1');
  });

  it('unchanged, the stored entries rebuild exactly the stored tree (nothing to replace)', () => {
    const stored = storedEntries(storedFemur());
    const { tree, unplaced } = buildTree(stored, 'undecided', defaultMainKey(stored));
    expect(unplaced).toEqual([]);
    expect(sameAsStored(tree, storedFemur())).toBe(true);
  });

  it('a stored CSV stays with its stored texture even when their names differ (a texture named "Oblasti")', () => {
    const tree = {
      id: 's-obj',
      name: 'koule.obj',
      senseType: 'MODEL' as const,
      relatedFiles: [
        { id: 's-main', name: 'Povrch', senseType: 'MAIN_TEXTURE' as const, relatedFiles: [] },
        {
          id: 's-areas',
          name: 'Oblasti',
          senseType: 'OTHER_TEXTURE' as const,
          relatedFiles: [{ id: 's-csv', name: 'koule-oblasti.csv', senseType: 'CSV_FILE' as const }],
        },
      ],
    };
    const stored = storedEntries(tree);
    const built = buildTree(stored, 'undecided', defaultMainKey(stored));
    expect(built.unplaced).toEqual([]);
    expect(sameAsStored(built.tree, tree)).toBe(true);
  });

  it('the same files are unchanged also when an accent is written apart from its letter (#928)', () => {
    const tree = { uploadId: 's', name: 'U\u0301pony.obj', fileSenseType: 'MODEL' as const };
    const stored = { id: 's', name: '\u00dapony.obj', senseType: 'MODEL' as const, relatedFiles: [] };
    expect(sameAsStored(tree, stored)).toBe(true);
  });

  it('a new texture joins the stored files – the model file is not uploaded again', () => {
    const stored = storedEntries(storedFemur());
    const added = entry('femur.1001-parts2.jpg', 'jpeg');
    const { tree } = buildTree([...stored, added], 'undecided', defaultMainKey(stored));
    expect(tree?.uploadId).toBe('s-obj');
    expect(tree?.relatedFiles?.map((n) => n.uploadId)).toEqual(['s-main', 's-parts1', 'u-femur.1001-parts2.jpg']);
    expect(tree?.relatedFiles?.[1]?.relatedFiles?.map((n) => n.uploadId)).toEqual(['s-csv1']);
    expect(sameAsStored(tree, storedFemur())).toBe(false);
  });

  it('a new CSV named after a stored texture pairs with it; a second CSV for it must be resolved explicitly', () => {
    const stored = storedEntries(storedFemur());
    const withoutCsv = stored.filter((e) => e.key !== 'stored-s-csv1');
    const csv = entry('femur.1001-parts1.csv', 'csv');
    expect(buildTree([...withoutCsv, csv], 'undecided', 'stored-s-main').tree?.relatedFiles?.[1]?.relatedFiles).toEqual(
      [expect.objectContaining({ uploadId: 'u-femur.1001-parts1.csv' })],
    );
    expect(
      buildTree([...stored, entry('femur.1001-parts1.csv', 'csv')], 'undecided', 'stored-s-main').unplaced,
    ).toEqual([{ key: expect.any(String), reason: 'SECOND_CSV' }]);
  });

  it('a second model file conflicts with the stored one (replace only explicitly); removing it leaves no model', () => {
    const stored = storedEntries(storedFemur());
    expect(conflictFor(stored, entry('tibia.obj', 'obj'), 'undecided')).toEqual({
      kind: 'second-model',
      existing: stored[0],
    });
    const withoutModel = stored.slice(1);
    expect(
      codes(formFindings({ name: 'Femur', entries: withoutModel, mode: 'undecided', hasStoredFiles: true }).errors),
    ).toContain('FORM_MODEL_MISSING');
  });

  it('renaming a stored texture or choosing another main texture is a change of the tree', () => {
    const stored = storedEntries(storedFemur());
    const renamed = stored.map((e) => (e.key === 'stored-s-main' ? { ...e, label: 'Kost' } : e));
    expect(sameAsStored(buildTree(renamed, 'undecided', 'stored-s-main').tree, storedFemur())).toBe(false);
    const swapped = buildTree(
      stored.filter((e) => e.key !== 'stored-s-csv1'),
      'undecided',
      'stored-s-parts1',
    ).tree;
    expect(swapped?.relatedFiles?.[0]).toMatchObject({ uploadId: 's-parts1', fileSenseType: 'MAIN_TEXTURE' });
  });
});

describe('the tree says which stored picture a new one replaces (replacesUploadId)', () => {
  const tree = (entries: readonly FileEntry[]) =>
    withReplacements(buildTree(entries, 'undecided', 'stored-s-main').tree!, entries, storedFemur());
  const replacing = (entries: readonly FileEntry[]) =>
    (tree(entries).relatedFiles ?? []).flatMap((n) => (n.replacesUploadId ? [[n.uploadId, n.replacesUploadId]] : []));
  const without = () => storedEntries(storedFemur()).filter((e) => e.key !== 'stored-s-parts1');

  it('names the stored texture, also through a picture that was never saved', () => {
    const one = entry('svaly.jpg', 'jpeg', { standsFor: ['s-parts1'] });
    expect(replacing([...without(), one])).toEqual([['u-svaly.jpg', 's-parts1']]);
    const two = entry('kosti.jpg', 'jpeg', { standsFor: ['u-svaly.jpg', 's-parts1'] });
    expect(replacing([...without(), two])).toEqual([['u-kosti.jpg', 's-parts1']]);
    expect(toApiTree(tree([...without(), one])).relatedFiles?.[1]).toMatchObject({ replacesUploadId: 's-parts1' });
  });

  it('names nothing that the model no longer has, the tree keeps, or another picture already replaces', () => {
    expect(replacing([...without(), entry('svaly.jpg', 'jpeg', { standsFor: ['s-gone', 's-obj'] })])).toEqual([]);
    const kept = entry('svaly.jpg', 'jpeg', { standsFor: ['s-parts1'] });
    expect(replacing([...storedEntries(storedFemur()), kept])).toEqual([]);
    const both = [kept, entry('kosti.jpg', 'jpeg', { standsFor: ['s-parts1'] })];
    expect(replacing([...without(), ...both])).toEqual([['u-svaly.jpg', 's-parts1']]);
  });
});

describe('the entries after a save the form stays on (afterSave)', () => {
  const opened = () => storedEntries(storedFemur());
  const without = () => opened().filter((e) => e.key !== 'stored-s-parts1');
  const first = entry('svaly.jpg', 'jpeg', { standsFor: ['s-parts1'], replaced: opened()[2]! });
  /** What was sent: the picture s-parts1 replaced by `first`. */
  const sentEntries = [...without(), first];
  const sentTree = buildTree(sentEntries, 'undecided', 'stored-s-main').tree!;

  it('what was sent is stored, with nothing left to come back', () => {
    const after = afterSave(sentEntries, sentEntries, sentTree);
    expect(after.every((e) => e.stored)).toBe(true);
    const saved = after.find((e) => e.uploadId === 'u-svaly.jpg')!;
    expect(saved).toMatchObject({ key: first.key, stored: { role: 'OTHER_TEXTURE', fileName: 'svaly.jpg' } });
    expect(saved.replaced).toBeUndefined();
    expect(saved.standsFor).toBeUndefined();
    expect(sameAsStored(buildTree(after, 'undecided', 'stored-s-main').tree, toStoredTree(toApiTree(sentTree)))).toBe(
      true,
    );
  });

  it('a picture replaced again while the save ran comes back to the saved one', () => {
    const second = entry('kosti.jpg', 'jpeg', { standsFor: ['u-svaly.jpg', 's-parts1'], replaced: opened()[2]! });
    const [now] = afterSave([...without(), second], sentEntries, sentTree).filter((e) => e.key === second.key);
    expect(now!.replaced).toMatchObject({ uploadId: 'u-svaly.jpg', key: first.key });
  });

  it('a replacement undone while the save ran stays removed: the released picture does not come back', () => {
    const after = afterSave(opened(), sentEntries, sentTree);
    expect(after.map((e) => e.uploadId)).toEqual(['s-obj', 's-main', 's-csv1']);
  });

  it('an areas file replaced while the save ran stays with the picture that took the old one’s place', () => {
    const tree = storedFemur();
    tree.relatedFiles[1]!.name = 'Svaly';
    const stored = storedEntries(tree);
    const picture = entry('nova.png', 'png', { label: 'Svaly', standsFor: ['s-parts1'], replaced: stored[2]! });
    const sent = stored.map((e) => (e.uploadId === 's-parts1' ? picture : e));
    const areas = entry('jine.csv', 'csv', { replaced: stored[3]!, standsFor: ['s-csv1'], csvOf: stored[2]!.key });
    const during = sent.map((e) => (e.uploadId === 's-csv1' ? areas : e));
    const after = afterSave(during, sent, buildTree(sent, 'undecided', 'stored-s-main').tree!);
    expect(buildTree(after, 'undecided', 'stored-s-main').unplaced).toEqual([]);
  });

  it('a name typed while the save ran stays, and a file added then knows what it stands for', () => {
    const second = entry('kosti.jpg', 'jpeg', { standsFor: ['s-parts1'], replaced: opened()[2]! });
    const renamed = sentEntries.map((e) => (e.key === first.key ? { ...e, label: 'Kosti' } : e));
    expect(afterSave(renamed, sentEntries, sentTree).find((e) => e.key === first.key)!.label).toBe('Kosti');
    const added = afterSave([...without(), second], sentEntries, sentTree).find((e) => e.key === second.key)!;
    expect(added.standsFor).toEqual(['u-svaly.jpg', 's-parts1']);
  });

  it('a sent file is still in the browser after the next save too', () => {
    const once = afterSave(sentEntries, sentEntries, sentTree);
    const twice = afterSave(once, once, sentTree);
    expect(twice.find((e) => e.key === first.key)!.stored).toMatchObject({ local: true, fileName: 'svaly.jpg' });
    expect(twice.find((e) => e.uploadId === 's-main')!.stored).not.toHaveProperty('local');
  });
});

// DEVCR-model-files round 1: a GLB that keeps its own texture (only OTHER_TEXTUREs) and an API-only background image.
describe('#244 round 2: stored GLB own texture and background images keep their roles', () => {
  const glbOwn = (withCsv: boolean) => ({
    id: 's-glb',
    name: 'femur.glb',
    senseType: 'MODEL' as const,
    relatedFiles: [
      {
        id: 's-upony',
        name: 'upony',
        senseType: 'OTHER_TEXTURE' as const,
        relatedFiles: withCsv ? [{ id: 's-upony-csv', name: 'upony.csv', senseType: 'CSV_FILE' as const }] : [],
      },
      ...(withCsv ? [] : [{ id: 's-svaly', name: 'Svaly', senseType: 'OTHER_TEXTURE' as const, relatedFiles: [] }]),
    ],
  });

  it('MAJOR-1: a stored GLB with textures but no main texture starts in "additional"; unchanged = the stored tree', () => {
    for (const tree of [glbOwn(false), glbOwn(true)]) {
      const stored = storedEntries(tree);
      const mode = storedMode(tree);
      expect(mode).toBe('additional');
      const key = mainKeyFor(stored, null, mode);
      expect(key).toBeNull();
      expect(sameAsStored(buildTree(stored, mode, key).tree, tree)).toBe(true);
      expect(formFindings({ name: 'Femur', entries: stored, mode, hasStoredFiles: true, mainKey: key }).errors).toEqual(
        [],
      );
    }
  });

  it('a GLB with a main texture, or an OBJ, starts "undecided" as before', () => {
    expect(storedMode(storedFemur())).toBe('undecided');
    expect(storedMode({ ...glbOwn(false), name: 'femur.obj' })).toBe('undecided');
    expect(storedMode({ id: 's-glb', name: 'femur.glb', senseType: 'MODEL' as const, relatedFiles: [] })).toBe(
      'undecided',
    );
  });

  it('NIT-3: a stored background image keeps its role, is never the main texture, and an unchanged tree stays equal', () => {
    const tree = {
      ...storedFemur(),
      relatedFiles: [
        ...storedFemur().relatedFiles,
        { id: 's-bg', name: 'pozadi.jpg', senseType: 'BACKGROUND_IMAGE' as const, relatedFiles: [] },
      ],
    };
    const stored = storedEntries(tree);
    expect(stored.find((e) => e.key === 'stored-s-bg')?.stored?.role).toBe('BACKGROUND_IMAGE');
    const bgFirst = [stored.find((e) => e.key === 'stored-s-bg')!, ...stored.filter((e) => e.key !== 'stored-s-bg')];
    expect(defaultMainKey(bgFirst)).toBe('stored-s-main');
    const { tree: built, unplaced } = buildTree(stored, 'undecided', defaultMainKey(stored));
    expect(unplaced).toEqual([]);
    expect(built?.relatedFiles?.find((n) => n.uploadId === 's-bg')?.fileSenseType).toBe('BACKGROUND_IMAGE');
    expect(sameAsStored(built, tree)).toBe(true);
    // Stored before the textures (any order is the same tree): still unchanged.
    const bgFirst2 = { ...tree, relatedFiles: [tree.relatedFiles.at(-1)!, ...tree.relatedFiles.slice(0, -1)] };
    expect(sameAsStored(buildTree(storedEntries(bgFirst2), 'undecided', 'stored-s-main').tree, bgFirst2)).toBe(true);
    // Chosen as the main texture by mistake (stale key): still a background image.
    expect(buildTree(stored, 'undecided', 'stored-s-bg').tree?.relatedFiles?.[0]?.uploadId).toBe('s-main');
  });
});

describe('#921 the failed files a new file takes the place of', () => {
  const file = (name: string, status: FileEntry['status'], more: Partial<FileEntry> = {}) =>
    entry(name, 'csv', { status, ...more });

  it('refused, blocked and broken off ones of that name, whatever its case and Unicode form; no other', () => {
    const name = 'části.csv';
    const list = [
      file(name, 'invalid', { key: 'a' }),
      file(name.toUpperCase().normalize('NFD'), 'rejected', { key: 'b' }),
      file(name, 'blocked', { key: 'c' }),
      file(name, 'interrupted', { key: 'd' }),
      file(name, 'uploading'),
      file(name, 'checking'),
      file(name, 'clean'),
      file(name, 'interrupted', { stored: { role: 'CSV_FILE' } }),
      file('jiné.csv', 'invalid'),
    ];
    expect(failedNamesakes(list, name.normalize('NFD')).map((e) => e.key)).toEqual(['a', 'b', 'c', 'd']);
  });
});
