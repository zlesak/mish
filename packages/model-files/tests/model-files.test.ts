import { describe, expect, it } from 'vitest';
import {
  allTextures,
  areaOptions,
  areasOf,
  assembleFileTree,
  checkFileTree,
  checkMainTexture,
  draftTextures,
  detectFileType,
  duplicateAreaColors,
  encodeModelDescription,
  fileRefFromUrl,
  inspectObj,
  MAX_DESCRIPTION_LENGTH,
  modelFileUrl,
  modelsForSelect,
  ObjInspector,
  parseAreasCsv,
  parseModelDescription,
  safeFileName,
  uploadIdsOf,
  type InputFileDesc,
  type ModelFileNode,
  type UploadFacts,
} from '../src/index.js';

const bytes = (...b: number[]) => Uint8Array.from(b);
const text = (s: string) => new TextEncoder().encode(s);
function glb(length: number, declared = length, version = 2): Uint8Array {
  const out = new Uint8Array(length);
  out.set([0x67, 0x6c, 0x54, 0x46]);
  const v = new DataView(out.buffer);
  v.setUint32(4, version, true);
  v.setUint32(8, declared, true);
  return out;
}

describe('type by content, not by name (#44, T-B4-05)', () => {
  it('GLB by its magic, version 2 and a declared length equal to the size', () => {
    expect(detectFileType(glb(64), 64)).toEqual({ type: 'glb', findings: [] });
    expect(detectFileType(glb(64, 99), 64).findings[0]?.code).toBe('FILE_CORRUPTED');
    expect(detectFileType(glb(64, 64, 1), 64).findings[0]?.code).toBe('FILE_CORRUPTED');
    expect(detectFileType(bytes(0x67, 0x6c, 0x54, 0x46, 2), 5).findings[0]?.code).toBe('FILE_CORRUPTED');
  });
  it('JPEG and PNG by magic bytes (PNG must start with IHDR)', () => {
    expect(detectFileType(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0), 6).type).toBe('jpeg');
    const png = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52);
    expect(detectFileType(png, 16)).toEqual({ type: 'png', findings: [] });
    const broken = png.slice();
    broken[12] = 0x41;
    expect(detectFileType(broken, 16).findings[0]?.code).toBe('FILE_CORRUPTED');
  });
  it('OBJ and CSV are told apart by their text; comments and blank lines are skipped', () => {
    expect(detectFileType(text('# Blender\n\nmtllib a.mtl\nv 0 0 0\n'), 30).type).toBe('obj');
    expect(detectFileType(text('o Cube\nv 1 2 3'), 14).type).toBe('obj');
    expect(detectFileType(text('\uFEFF#0007ff;trochanter major\n#2aff00;caput'), 40).type).toBe('csv');
  });
  it('an HTML or SVG "texture", a binary blob and an empty file are refused (FILE_TYPE_UNKNOWN / FILE_EMPTY)', () => {
    expect(detectFileType(text('<svg onload="alert(1)"/>'), 24)).toEqual({
      type: null,
      findings: [{ code: 'FILE_TYPE_UNKNOWN', severity: 'error' }],
    });
    expect(detectFileType(text('<html><script>x</script>'), 24).type).toBeNull();
    expect(detectFileType(bytes(1, 2, 0, 4), 4).type).toBeNull();
    expect(detectFileType(bytes(0xc3, 0x28), 2).type).toBeNull(); // invalid UTF-8
    expect(detectFileType(new Uint8Array(0), 0).findings[0]?.code).toBe('FILE_EMPTY');
  });
  it('a multi-byte character cut at the end of the sniffed prefix is still text', () => {
    const head = text('v 0 0 0\n# příčná');
    expect(detectFileType(head.subarray(0, head.length - 1), 1_000).type).toBe('obj');
  });
});

describe('FILE-022 OBJ checks (#44: no references outside the uploaded files)', () => {
  it('a path or URL in mtllib is an error with its line; a plain name is only a warning', () => {
    expect(inspectObj('v 0 0 0\nvt 0 0\nf 1 1 1\nmtllib ../../etc/passwd\n')).toEqual([
      { code: 'OBJ_EXTERNAL_REFERENCE', severity: 'error', params: { line: 4 } },
    ]);
    expect(inspectObj('mtllib https://evil.test/x.mtl\nv 0 0 0\nvt 0 0\nf 1 1 1').map((f) => f.code)).toEqual([
      'OBJ_EXTERNAL_REFERENCE',
    ]);
    expect(inspectObj('mtllib C:\\models\\a.mtl\nv 0 0 0\nvt 0 0\nf 1 1 1')[0]?.code).toBe('OBJ_EXTERNAL_REFERENCE');
    expect(inspectObj('mtllib femur.mtl\nv 0 0 0\nvt 0 0\nf 1 1 1')).toEqual([
      { code: 'OBJ_MATERIAL_IGNORED', severity: 'warning', params: { line: 1 } },
    ]);
  });
  it('no vertices or no faces = a damaged file; no vt = a warning', () => {
    expect(inspectObj('# nothing\n').map((f) => f.code)).toEqual(['FILE_CORRUPTED']);
    expect(inspectObj('v 0 0 0\n').map((f) => f.code)).toEqual(['FILE_CORRUPTED', 'OBJ_WITHOUT_TEXTURE_COORDS']);
    expect(inspectObj('v 0 0 0\nf 1 1 1\n')).toEqual([{ code: 'OBJ_WITHOUT_TEXTURE_COORDS', severity: 'warning' }]);
  });
  it('NIT 3: a NUL byte anywhere (a valid text head on a binary tail) is a damaged file', () => {
    const nul = String.fromCharCode(0);
    expect(inspectObj(`v 0 0 0\nvt 0 0\nf 1 1 1\n${nul}${nul}binary`).map((f) => f.code)).toContain('FILE_CORRUPTED');
  });

  it('fed in chunks that cut lines anywhere, it finds the same', () => {
    const obj = 'v 0 0 0\r\nvt 0 0\r\nf 1 1 1\r\nmtllib ../x.mtl\r\n';
    for (let size = 1; size < obj.length; size++) {
      const inspector = new ObjInspector();
      for (let i = 0; i < obj.length; i += size) inspector.feed(obj.slice(i, i + size));
      expect(inspector.finish(), `chunk ${size}`).toEqual(inspectObj(obj));
    }
  });
});

describe('safe file names (#44, T-B4-05)', () => {
  it('keeps only the last path segment, without control or bidi characters', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('C:\\Users\\a\\lebka.glb')).toBe('lebka.glb');
    expect(safeFileName(`evil${String.fromCharCode(0x202e)}gpj.exe`)).toBe('evilgpj.exe');
    expect(safeFileName(`a${String.fromCharCode(0)}b${String.fromCharCode(10)}.csv`)).toBe('ab.csv');
    expect(safeFileName('..')).toBe('file');
    expect(safeFileName('')).toBe('file');
    expect(safeFileName(null)).toBe('file');
  });
  it('NFC, and a long name is cut to 200 characters keeping the extension', () => {
    expect(safeFileName('pr\u030Ci\u0301c\u030Cna\u0301.glb')).toBe('příčná.glb'.normalize('NFC'));
    const long = safeFileName(`${'a'.repeat(300)}.glb`);
    expect([...long]).toHaveLength(200);
    expect(long.endsWith('.glb')).toBe(true);
  });
});

describe('FILE-010 areas CSV', () => {
  it('parses `#colour;Name` rows, trims, skips blank lines, any line end', () => {
    expect(parseAreasCsv('#ff0000;Head\n#00ff00;Neck')).toEqual({
      areas: [
        { color: '#ff0000', name: 'Head' },
        { color: '#00ff00', name: 'Neck' },
      ],
      errors: [],
    });
    expect(parseAreasCsv('  #AABBCC ; Lalok  \r\n\r\n#0000fe;x\r#00FF01;y\n').areas).toEqual([
      { color: '#aabbcc', name: 'Lalok' },
      { color: '#0000fe', name: 'x' },
      { color: '#00ff01', name: 'y' },
    ]);
  });
  it('reports every bad line with its number', () => {
    expect(parseAreasCsv('#ff0000;Head\ninvalid-row\n#ff0000;a;b\nred;x\n#00ff00;  ').errors).toEqual([
      { line: 2, code: 'CSV_ROW_FORMAT' },
      { line: 3, code: 'CSV_ROW_FORMAT' },
      { line: 4, code: 'CSV_COLOR_FORMAT' },
      { line: 5, code: 'CSV_NAME_EMPTY' },
    ]);
  });
});

const facts = (map: Record<string, UploadFacts>) => (id: string) => map[id];
const node = (uploadId: string, fileSenseType: InputFileDesc['fileSenseType'], ...relatedFiles: InputFileDesc[]) => ({
  uploadId,
  fileSenseType,
  relatedFiles,
});
const known = facts({
  m: { fileType: 'glb', fileName: 'model.glb' },
  o: { fileType: 'obj', fileName: 'other.obj' },
  t: { fileType: 'jpeg', fileName: 'texture.jpg' },
  t2: { fileType: 'png', fileName: 't2.png' },
  c: { fileType: 'csv', fileName: 'areas.csv' },
});

describe('file tree rules', () => {
  it('FILE-001: a valid tree model → texture → csv passes', () => {
    expect(checkFileTree(node('m', 'MODEL', node('t', 'OTHER_TEXTURE', node('c', 'CSV_FILE'))), known)).toEqual([]);
  });
  it('MOD-001: the root must be the model', () => {
    expect(checkFileTree(node('t', 'MAIN_TEXTURE'), known).map((f) => f.code)).toContain('ROOT_NOT_MODEL');
  });
  it('FILE-002: a file in two branches is one upload id', () => {
    const tree = node('m', 'MODEL', node('t', 'OTHER_TEXTURE'), node('t', 'MAIN_TEXTURE'));
    expect(checkFileTree(tree, known)).toEqual([]);
    expect(uploadIdsOf(tree)).toEqual(['m', 't']);
  });
  it('FILE-003: an unknown upload is refused with its name and pointer', () => {
    const tree = node('m', 'MODEL', { uploadId: 'gone', name: 'missing.jpg', fileSenseType: 'OTHER_TEXTURE' });
    expect(checkFileTree(tree, known)).toEqual([
      {
        code: 'UPLOAD_UNKNOWN',
        severity: 'error',
        pointer: '/files/relatedFiles/0/uploadId',
        params: { name: 'missing.jpg' },
      },
    ]);
  });
  it('FILE-004: a file that is its own ancestor is refused', () => {
    const tree = node('m', 'MODEL', node('t', 'OTHER_TEXTURE', node('t', 'CSV_FILE')));
    expect(checkFileTree(tree, known).map((f) => f.code)).toContain('TREE_CYCLE');
  });
  it('FILE-005: depth 8 at most (root = 0)', () => {
    const chain = (depth: number): InputFileDesc =>
      depth === 0 ? node('c', 'CSV_FILE') : { ...node(`x${depth}`, 'CSV_FILE'), relatedFiles: [chain(depth - 1)] };
    const deep = node('m', 'MODEL', chain(8)); // a node at depth 9
    expect(checkFileTree(deep, () => ({ fileType: 'csv', fileName: 'x' })).map((f) => f.code)).toContain(
      'TREE_TOO_DEEP',
    );
    const ok = node('m', 'MODEL', chain(7)); // deepest node at depth 8
    expect(checkFileTree(ok, () => ({ fileType: 'csv', fileName: 'x' })).map((f) => f.code)).not.toContain(
      'TREE_TOO_DEEP',
    );
  });
  it('FILE-013: one model file only, roles accept only their types and places', () => {
    expect(checkFileTree(node('m', 'MODEL', node('o', 'MODEL')), known).map((f) => f.code)).toEqual(
      expect.arrayContaining(['MODEL_FILE_COUNT', 'FILE_ROLE_MISPLACED']),
    );
    expect(checkFileTree(node('m', 'MODEL', node('c', 'MAIN_TEXTURE')), known)[0]).toMatchObject({
      code: 'FILE_ROLE_TYPE_MISMATCH',
      params: { role: 'MAIN_TEXTURE', fileType: 'csv' },
    });
    expect(checkFileTree(node('t', 'MODEL'), known)[0]?.code).toBe('FILE_ROLE_TYPE_MISMATCH');
    expect(checkFileTree(node('m', 'MODEL', node('c', 'CSV_FILE')), known)[0]?.code).toBe('FILE_ROLE_MISPLACED');
    expect(checkMainTexture(node('m', 'MODEL', node('t', 'MAIN_TEXTURE'), node('t2', 'MAIN_TEXTURE')))[0]?.code).toBe(
      'MAIN_TEXTURE_COUNT',
    );
  });
});

describe('FILE-012 / FILE-013 upload form placement', () => {
  const f = (uploadId: string, fileName: string, fileType: 'glb' | 'obj' | 'jpeg' | 'png' | 'csv') => ({
    uploadId,
    fileName,
    fileType,
  });
  it('CSV goes to the texture with the same base name, before or after it; the main texture gets none', () => {
    const { tree, unplaced } = assembleFileTree([
      f('c1', 'detail.csv', 'csv'),
      f('m', 'organ.glb', 'glb'),
      f('t0', 'main.jpg', 'jpeg'),
      f('c0', 'main.csv', 'csv'),
      f('t1', 'detail.jpg', 'jpeg'),
    ]);
    expect(tree).toMatchObject(
      node('m', 'MODEL', node('t0', 'MAIN_TEXTURE'), node('t1', 'OTHER_TEXTURE', node('c1', 'CSV_FILE'))),
    );
    expect(tree?.relatedFiles?.[0]).toMatchObject({ name: 'main.jpg' });
    expect(unplaced).toEqual([{ uploadId: 'c0', fileName: 'main.csv', reason: 'CSV_FOR_MAIN_TEXTURE' }]);
  });
  it('CSV goes to its texture also when one name has the accent apart from the letter (#924)', () => {
    const { tree, unplaced } = assembleFileTree([
      f('m', 'organ.glb', 'glb'),
      f('t0', 'main.jpg', 'jpeg'),
      f('t1', '\u00dapony.jpg', 'jpeg'),
      f('c1', 'U\u0301pony.csv', 'csv'),
    ]);
    expect(tree?.relatedFiles?.[1]?.relatedFiles).toMatchObject([{ uploadId: 'c1' }]);
    expect(unplaced).toEqual([]);
  });
  it('a second model file is refused, not swapped in; CSV without texture is not placed', () => {
    const { tree, unplaced } = assembleFileTree([
      f('m', 'organ.glb', 'glb'),
      f('o', 'other.obj', 'obj'),
      f('c', 'lonely.csv', 'csv'),
    ]);
    expect(tree?.uploadId).toBe('m');
    expect(unplaced.map((u) => u.reason)).toEqual(['SECOND_MODEL', 'CSV_WITHOUT_TEXTURE']);
  });
  it('no model file yet = no tree', () => {
    expect(assembleFileTree([f('t', 'a.jpg', 'jpeg')]).tree).toBeNull();
  });
});

const stored = (
  id: string,
  senseType: ModelFileNode['senseType'],
  ...relatedFiles: ModelFileNode[]
): ModelFileNode => ({
  id,
  name: `${id}.x`,
  senseType,
  relatedFiles,
});

describe('textures and areas (MOD-002, MOD-003, MOD-005, MOD-015, FILE-011)', () => {
  it('MOD-002: main = first MAIN_TEXTURE (isPrimary), others in order, areas = first CSV child', () => {
    const root = stored(
      'model-file',
      'MODEL',
      stored('tex-main', 'MAIN_TEXTURE'),
      stored('tex-other', 'OTHER_TEXTURE', stored('csv-1', 'CSV_FILE'), stored('csv-2', 'CSV_FILE')),
    );
    const d = draftTextures(root, (id) => (id === 'csv-1' ? '#AABBCC;Lalok\n#aabbcc;Again\n#112233;Spánek' : 'never'));
    expect(d.mainTexture).toMatchObject({ isPrimary: true, csvContent: null, modelId: 'model-file', areas: [] });
    expect(d.otherTextures).toEqual([
      {
        name: 'tex-other.x',
        textureFileId: 'tex-other',
        modelId: 'model-file',
        isPrimary: false,
        csvContent: '#AABBCC;Lalok\n#aabbcc;Again\n#112233;Spánek',
        // One area per colour, the first row wins (the mask tells areas apart by colour only).
        areas: [
          { color: '#aabbcc', name: 'Lalok' },
          { color: '#112233', name: 'Spánek' },
        ],
      },
    ]);
    expect(d.hasTextures).toBe(true);
  });
  it('MOD-003 / MOD-005: a model without textures has none and hasTextures false', () => {
    expect(draftTextures(stored('m', 'MODEL'), () => null)).toEqual({
      mainTexture: null,
      otherTextures: [],
      hasTextures: false,
    });
    expect(draftTextures(stored('m', 'MODEL', stored('t', 'MAIN_TEXTURE')), () => null).hasTextures).toBe(true);
  });
  it('MOD-015: all textures, main first', () => {
    expect(allTextures({ mainTexture: 'M', otherTextures: ['A', 'B'] })).toEqual(['M', 'A', 'B']);
    expect(allTextures({ mainTexture: null, otherTextures: [] })).toEqual([]);
    expect(allTextures({ mainTexture: null, otherTextures: ['A'] })).toEqual(['A']);
  });
  it('FILE-011: areas only from other textures, each model once', () => {
    const model = {
      id: 'model-1',
      mainTexture: { id: 'main', areas: [{ areaId: 'm-1', color: '#123456', name: 'Ignored' }] },
      otherTextures: [
        {
          id: 'texture-1',
          areas: [
            { areaId: 'a-1', color: '#ff0000', name: 'Head' },
            { areaId: 'a-2', color: '#00ff00', name: 'Neck' },
          ],
        },
        { id: 'texture-2', areas: [{ areaId: 'a-3', color: '#0000ff', name: 'Body' }] },
      ],
    };
    const options = areaOptions([model, model]);
    expect(options).toHaveLength(3);
    expect(options[0]).toEqual({
      modelId: 'model-1',
      textureId: 'texture-1',
      areaId: 'a-1',
      color: '#ff0000',
      name: 'Head',
    });
    expect(areasOf(model)).toEqual({
      'texture-1': [
        { areaId: 'a-1', color: '#ff0000', name: 'Head' },
        { areaId: 'a-2', color: '#00ff00', name: 'Neck' },
      ],
      'texture-2': [{ areaId: 'a-3', color: '#0000ff', name: 'Body' }],
    });
  });
});

describe('MOD-016 models for a picker', () => {
  it('dedupes by id and keeps the main flag', () => {
    expect(modelsForSelect({ main: 'model-1', 'sub-1': 'model-1', 'sub-2': 'model-2' })).toEqual([
      { id: 'model-1', mainItem: true },
      { id: 'model-2', mainItem: false },
    ]);
  });
});

describe('MOD-017 description', () => {
  it('thumbnail only when the encoded JSON would be too long, without or with an invalid background', () => {
    const big = `data:image/png;base64,${'A'.repeat(260_000)}`;
    expect(encodeModelDescription(big, { type: 'color', value: '#ff0000' })).toBe(big);
    expect(encodeModelDescription('thumb', null)).toBe('thumb');
    expect(encodeModelDescription('thumb', { type: 'color', value: 'red' })).toBe('thumb');
    const encoded = encodeModelDescription('thumb', { type: 'color', value: '#ff0000' })!;
    expect(encoded.length).toBeLessThanOrEqual(MAX_DESCRIPTION_LENGTH);
    expect(parseModelDescription(encoded)).toEqual({
      thumbnailDataUrl: 'thumb',
      background: { type: 'color', value: '#ff0000' },
    });
  });
  it('an old plain thumbnail string reads as a thumbnail without background', () => {
    expect(parseModelDescription('thumb')).toEqual({ thumbnailDataUrl: 'thumb', background: null });
    expect(parseModelDescription(null)).toEqual({ thumbnailDataUrl: null, background: null });
  });
});

describe('FILE-014 / FILE-020 / FILE-021 download addresses', () => {
  it('builds the address of a stored file and refuses ids that could leave the path', () => {
    expect(modelFileUrl('665f1c2ab4a3e21f9c0d1e7a', '6a6b821c95b2ddc6bb4aa8d1')).toBe(
      '/api/models/665f1c2ab4a3e21f9c0d1e7a/files/6a6b821c95b2ddc6bb4aa8d1',
    );
    for (const bad of ['../../etc/passwd', 'id?x=1', '', 'a/b']) expect(() => modelFileUrl('m1', bad), bad).toThrow();
  });
  it('reads the ids back out of an address', () => {
    expect(fileRefFromUrl('https://mish/api/models/m1/files/file-1?v=2')).toEqual({ modelId: 'm1', fileId: 'file-1' });
    expect(fileRefFromUrl('/api/models/m1/files/file-1/preview')).toEqual({ modelId: 'm1', fileId: 'file-1' });
    expect(fileRefFromUrl('/api/models/m1/files/')).toBeNull();
    expect(fileRefFromUrl('https://example.org/image.png')).toBeNull();
  });
});

describe('a colour of several areas of one CSV (MOD-043)', () => {
  const duplicates = (csv: string) => duplicateAreaColors(parseAreasCsv(csv).areas);
  const rows = (n: number, color: (i: number) => number) =>
    Array.from({ length: n }, (_, i) => `#${color(i).toString(16).padStart(6, '0')};Oblast ${i}`).join('\n');

  it('names every area of every such colour, whatever the case of the colour', () => {
    const csv = '#FF0000;Hlavice\n#00ff00;Krk\n#ff0000; Tělo \n#ff0000;Hrbol\n#00FF00;Hrana\n#0000ff;Jiná';
    expect(duplicates(csv)).toEqual({
      colors: [
        { color: '#ff0000', names: ['Hlavice', 'Tělo', 'Hrbol'] },
        { color: '#00ff00', names: ['Krk', 'Hrana'] },
      ],
      more: false,
    });
  });

  it('a line written twice is one area; colours that are only close are not the same', () => {
    expect(duplicates('#ff0000;Hlavice\n#ff0000;Hlavice\n#ff0001;Krk').colors).toEqual([]);
  });

  it('lists at most 10 names of a colour and 10 colours, and says that there are more', () => {
    const ten = duplicates(rows(10, () => 1));
    expect(ten.colors[0]!.names).toHaveLength(10);
    expect(ten.colors[0]!.names).not.toContain('…');
    expect(duplicates(rows(11, () => 1)).colors[0]!.names.slice(9)).toEqual(['Oblast 9', '…']);
    expect(duplicates(rows(20, (i) => i % 10)).more).toBe(false);
    const many = duplicates(rows(22, (i) => i % 11));
    expect([many.colors.length, many.more]).toEqual([10, true]);
  });

  it('cuts a long name to 80 characters and …, never inside a surrogate pair', () => {
    const exact = 'a'.repeat(80);
    const pair = `${'b'.repeat(79)}🦴tail`;
    expect(duplicates(`#000001;${exact}\n#000001;${pair}`).colors[0]!.names).toEqual([exact, `${'b'.repeat(79)}…`]);
    expect(duplicates(`#000001;x\n#000001;${'c'.repeat(500_000)}`).colors[0]!.names[1]).toBe(`${'c'.repeat(80)}…`);
  });
});
