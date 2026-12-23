// MOD-029…031 (R88): stable texture and area ids across a file replacement. Pure pairing rules, tested by rule and as
// fast-check properties (identity, recolour only, two equal names, permuted CSV rows, a kept file keeps its id).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  matchAreas,
  matchTextures,
  normalizeName,
  relinkTextures,
  type Area,
  type DerivedTexture,
  type TextureArea,
  type TextureDraft,
  type TextureDrafts,
} from '../src/index.js';

const counter = () => {
  let n = 0;
  return () => `new-${++n}`;
};

const area = (areaId: string, color: string, name: string): TextureArea => ({ areaId, color, name });
const texture = (id: string, fileId: string, name: string | null, isPrimary: boolean, areas: TextureArea[] = []) =>
  ({ id, name, textureFileId: fileId, modelId: 'model-file', isPrimary, csvContent: null, areas }) as DerivedTexture;
const draft = (fileId: string, name: string | null, isPrimary: boolean, areas: Area[] = []): TextureDraft => ({
  name,
  textureFileId: fileId,
  modelId: 'model-file-2',
  isPrimary,
  csvContent: null,
  areas,
});
const drafts = (main: TextureDraft | null, ...others: TextureDraft[]): TextureDrafts => ({
  mainTexture: main,
  otherTextures: others,
  hasTextures: main !== null || others.length > 0,
});

describe('normalizeName', () => {
  it('ignores case, diacritics and repeated or outer spaces', () => {
    expect(normalizeName('  Lalok   ČELNÍ ')).toBe('lalok celni');
    expect(normalizeName('Lalok čelní')).toBe(normalizeName('LALOK CELNI'));
    expect(normalizeName('Lalok')).not.toBe(normalizeName('Lalok 2'));
  });
});

describe('matchTextures (MOD-029)', () => {
  it('pairs main with main whatever the file name', () => {
    expect(
      matchTextures([{ id: 't-main', name: 'main.jpg', isPrimary: true }], [{ name: 'other.png', isPrimary: true }]),
    ).toEqual(['t-main']);
  });
  it('pairs other textures by normalized file name without the extension', () => {
    const old = [
      { id: 't-a', name: 'Lebka.jpg', isPrimary: false },
      { id: 't-b', name: 'kost.jpg', isPrimary: false },
    ];
    expect(
      matchTextures(old, [
        { name: 'KOST.png', isPrimary: false },
        { name: 'lebka.JPG', isPrimary: false },
        { name: 'nova.jpg', isPrimary: false },
      ]),
    ).toEqual(['t-b', 't-a', null]);
  });
  it('an other texture never pairs with the main one, nor main with an other of the same name', () => {
    expect(
      matchTextures([{ id: 't-main', name: 'a.jpg', isPrimary: true }], [{ name: 'a.jpg', isPrimary: false }]),
    ).toEqual([null]);
    expect(
      matchTextures([{ id: 't-a', name: 'a.jpg', isPrimary: false }], [{ name: 'a.jpg', isPrimary: true }]),
    ).toEqual([null]);
  });
  it('two other textures of the same normalized name are both new (ambiguous), on either side', () => {
    expect(
      matchTextures(
        [{ id: 't-a', name: 'a.jpg', isPrimary: false }],
        [
          { name: 'a.jpg', isPrimary: false },
          { name: 'A.png', isPrimary: false },
        ],
      ),
    ).toEqual([null, null]);
    expect(
      matchTextures(
        [
          { id: 't-a', name: 'a.jpg', isPrimary: false },
          { id: 't-b', name: 'a.png', isPrimary: false },
        ],
        [{ name: 'a.jpg', isPrimary: false }],
      ),
    ).toEqual([null]);
  });
  it('DEVCR MAJOR-1: a kept file pairs first, whatever its label (the label is what the teacher edits)', () => {
    expect(
      matchTextures(
        [{ id: 't-a', name: 'Oblasti', textureFileId: 'f-a', fileName: 'lebka.jpg', isPrimary: false }],
        [{ name: 'Oblasti mozku', textureFileId: 'f-a', fileName: 'lebka.jpg', isPrimary: false }],
      ),
    ).toEqual(['t-a']);
  });
  it('DEVCR MAJOR-1: a re-upload pairs by the file name even when the stored label was customised', () => {
    expect(
      matchTextures(
        [{ id: 't-a', name: 'Oblasti mozku', textureFileId: 'f-a', fileName: 'lebka.jpg', isPrimary: false }],
        // the form labels a new upload after its file name ("lebka")
        [{ name: 'lebka', textureFileId: 'g-a', fileName: 'Lebka.png', isPrimary: false }],
      ),
    ).toEqual(['t-a']);
  });
  it('order: kept file before file name before label; each step only when unambiguous on both sides', () => {
    const current = [
      { id: 't-a', name: 'X', textureFileId: 'f-a', fileName: 'a.jpg', isPrimary: false },
      { id: 't-b', name: 'Y', textureFileId: 'f-b', fileName: 'b.jpg', isPrimary: false },
      { id: 't-c', name: 'Z', textureFileId: 'f-c', fileName: 'c.jpg', isPrimary: false },
    ];
    expect(
      matchTextures(current, [
        // the file of t-a kept, but now named like t-b's file: the kept file wins
        { name: 'Y', textureFileId: 'f-a', fileName: 'b.jpg', isPrimary: false },
        // a new file with t-b's file name: t-b is still free, the file name pairs it
        { name: 'nic', textureFileId: 'g-1', fileName: 'B.png', isPrimary: false },
        // a new file with an unknown name, labelled like t-c: the label pairs it
        { name: 'z', textureFileId: 'g-2', fileName: 'jina.jpg', isPrimary: false },
      ]),
    ).toEqual(['t-a', 't-b', 't-c']);
    // the file name outranks the label: a.png pairs with a.jpg's texture although its label is t-b's
    expect(
      matchTextures(current.slice(0, 2), [{ name: 'Y', textureFileId: 'g-3', fileName: 'a.png', isPrimary: false }]),
    ).toEqual(['t-a']);
    // the same kept file twice is ambiguous: both fall through to the names (here nothing pairs)
    expect(
      matchTextures(
        [{ id: 't-a', name: 'X', textureFileId: 'f-a', fileName: 'a.jpg', isPrimary: false }],
        [
          { name: 'P', textureFileId: 'f-a', fileName: 'p.jpg', isPrimary: false },
          { name: 'Q', textureFileId: 'f-a', fileName: 'q.jpg', isPrimary: false },
        ],
      ),
    ).toEqual([null, null]);
  });
  it('DEVCR NIT-R2-1 (PV-7): a kept lebka.jpg plus a new upload also named lebka.jpg never share one texture id', () => {
    // Step 1 pairs the kept file; the new lebka.jpg must not pair with the same (already taken) texture in step 2.
    const current = [{ id: 't-a', name: 'Lebka', textureFileId: 'f-a', fileName: 'lebka.jpg', isPrimary: false }];
    expect(
      matchTextures(current, [
        { name: 'Lebka', textureFileId: 'f-a', fileName: 'lebka.jpg', isPrimary: false },
        { name: 'lebka', textureFileId: 'g-1', fileName: 'lebka.jpg', isPrimary: false },
      ]),
    ).toEqual(['t-a', null]);
    // The same through relinkTextures: two textures, two different ids.
    const r = relinkTextures(
      { mainTexture: null, otherTextures: [texture('t-a', 'f-a', 'Lebka', false)] },
      drafts(
        null,
        { ...draft('f-a', 'Lebka', false), fileName: 'lebka.jpg' },
        {
          ...draft('g-1', 'lebka', false),
          fileName: 'lebka.jpg',
        },
      ),
      { newId: counter() },
    );
    const ids = r.otherTextures.map((t) => t.id);
    expect(ids).toEqual(['t-a', 'new-1']);
  });
  it('a texture without a name pairs only as the main one', () => {
    expect(matchTextures([{ id: 't-a', name: null, isPrimary: false }], [{ name: null, isPrimary: false }])).toEqual([
      null,
    ]);
  });
});

describe('matchTextures: a replaced file (replacesFileId)', () => {
  const old = (id: string, fileId: string, name: string, isPrimary = false) => ({
    id,
    textureFileId: fileId,
    name,
    fileName: `${name}.png`,
    isPrimary,
  });
  const next = (fileId: string, name: string, replacesFileId?: string, isPrimary = false) => ({
    textureFileId: fileId,
    name,
    isPrimary,
    ...(replacesFileId === undefined ? {} : { replacesFileId }),
  });

  it('pairs before the file name and the label', () => {
    const current = [old('t-a', 'f-a', 'oblasti'), old('t-b', 'f-b', 'kosti')];
    expect(matchTextures(current, [next('g1', 'kosti', 'f-a'), next('g2', 'Svaly')])).toEqual(['t-a', null]);
    // Two pictures that swap names: each follows the file it replaces.
    expect(matchTextures(current, [next('g1', 'kosti', 'f-a'), next('g2', 'oblasti', 'f-b')])).toEqual(['t-a', 't-b']);
  });

  it('the main texture still pairs with the main one', () => {
    const current = [old('t-main', 'f-main', 'povrch', true), old('t-a', 'f-a', 'oblasti')];
    expect(matchTextures(current, [next('g1', 'nova', 'f-a', true)])).toEqual(['t-main']);
  });

  it('carries the id across main and other when no main texture is on the other side', () => {
    expect(matchTextures([old('t-main', 'f-main', 'povrch', true)], [next('g1', 'Svaly', 'f-main')])).toEqual([
      't-main',
    ]);
    expect(matchTextures([old('t-a', 'f-a', 'oblasti')], [next('g1', 'Svaly', 'f-a', true)])).toEqual(['t-a']);
  });

  it('one new file used in two nodes takes the replaced id once', () => {
    expect(matchTextures([old('t-a', 'f-a', 'oblasti')], [next('g1', 'x', 'f-a'), next('g1', 'y', 'f-a')])).toEqual([
      't-a',
      null,
    ]);
  });

  it('a file that is no longer current pairs nothing', () => {
    expect(matchTextures([old('t-a', 'f-a', 'oblasti')], [next('g1', 'Svaly', 'f-gone')])).toEqual([null]);
  });
});

describe('matchAreas (MOD-030)', () => {
  const old = [area('a-1', '#ff0000', 'Lalok'), area('a-2', '#00ff00', 'Mozeček')];
  it('same colour keeps the id (rename)', () => {
    expect(matchAreas(old, [{ color: '#ff0000', name: 'Lalok čelní' }])).toEqual(['a-1']);
  });
  it('otherwise an unambiguous equal normalized name keeps the id (recolour)', () => {
    expect(
      matchAreas(old, [
        { color: '#0000ff', name: ' lalok ' },
        { color: '#00ff00', name: 'Mozecek' },
      ]),
    ).toEqual(['a-1', 'a-2']);
  });
  it('two rows of the same name are new ids', () => {
    expect(
      matchAreas(old, [
        { color: '#0000ff', name: 'Lalok' },
        { color: '#00ffff', name: 'Lalok' },
      ]),
    ).toEqual([null, null]);
    expect(
      matchAreas(
        [area('a-1', '#ff0000', 'Lalok'), area('a-2', '#00ff00', 'Lalok')],
        [{ color: '#0000ff', name: 'Lalok' }],
      ),
    ).toEqual([null]);
  });
  it('an area taken by colour is not taken again by name', () => {
    expect(
      matchAreas(
        [area('a-1', '#ff0000', 'Lalok')],
        [
          { color: '#ff0000', name: 'Jiný' },
          { color: '#0000ff', name: 'Lalok' },
        ],
      ),
    ).toEqual(['a-1', null]);
  });
  it('neither colour nor name: new', () => {
    expect(matchAreas(old, [{ color: '#123456', name: 'Nové' }])).toEqual([null]);
  });
});

describe('relinkTextures (MOD-029…MOD-032)', () => {
  const current = {
    mainTexture: texture('t-main', 'f-main', 'main.jpg', true),
    otherTextures: [
      texture('t-a', 'f-a', 'lebka.jpg', false, [area('a-1', '#ff0000', 'Lalok'), area('a-2', '#00ff00', 'Spánek')]),
      texture('t-b', 'f-b', 'kost.jpg', false, [area('b-1', '#0000ff', 'Hlavice')]),
    ],
  };

  it('first upload: every texture and area gets a new id', () => {
    const r = relinkTextures(
      null,
      drafts(draft('f1', 'main.jpg', true), draft('f2', 'a.jpg', false, [{ color: '#ff0000', name: 'X' }])),
      { newId: counter() },
    );
    expect(r.mainTexture?.id).toBe('new-1');
    expect(r.otherTextures[0]).toMatchObject({
      id: 'new-2',
      textureFileId: 'f2',
      areas: [area('new-3', '#ff0000', 'X')],
    });
    expect(r.report).toEqual({ relinked: [], removed: [], added: [] });
    expect(r.mappingErrors).toEqual([]);
  });

  it('a replacement keeps the ids of paired textures and areas and reports what changed', () => {
    const r = relinkTextures(
      current,
      drafts(
        draft('g-main', 'main-new.png', true),
        draft('g-a', 'Lebka.png', false, [
          { color: '#ff00ff', name: 'Lalok' },
          { color: '#00ff00', name: 'Spánková kost' },
          { color: '#abcdef', name: 'Nová' },
        ]),
        draft('g-c', 'jina.jpg', false, [{ color: '#0000ff', name: 'Hlavice' }]),
      ),
      { newId: counter() },
    );
    expect(r.mainTexture).toMatchObject({ id: 't-main', textureFileId: 'g-main', modelId: 'model-file-2' });
    expect(r.otherTextures.map((t) => t.id)).toEqual(['t-a', 'new-2']);
    expect(r.otherTextures[0]!.areas).toEqual([
      area('a-1', '#ff00ff', 'Lalok'),
      area('a-2', '#00ff00', 'Spánková kost'),
      area('new-1', '#abcdef', 'Nová'),
    ]);
    // A texture that does not pair (kost.jpg → jina.jpg) is new: its areas are new too, even with the same colour.
    expect(r.otherTextures[1]!.areas).toEqual([area('new-3', '#0000ff', 'Hlavice')]);
    expect(r.report.relinked).toEqual([
      { textureId: 't-a', areaId: 'a-1', changes: ['color', 'texture'] },
      { textureId: 't-a', areaId: 'a-2', changes: ['name', 'texture'] },
    ]);
    expect(r.report.removed).toEqual([{ textureId: 't-b', areaId: 'b-1', name: 'Hlavice' }]);
    expect(r.report.added).toEqual([{ textureId: 't-a', color: '#abcdef', name: 'Nová' }]);
  });

  it('DEVCR P1: a label rename of a kept file keeps the texture and area ids and reports nothing', () => {
    const areas = [area('a-1', '#ff0000', 'Lalok')];
    const r = relinkTextures(
      {
        mainTexture: texture('t-main', 'f-main', 'Povrch', true),
        otherTextures: [texture('t-a', 'f-a', 'Oblasti', false, areas)],
      },
      drafts(
        draft('f-main', 'Povrch', true),
        draft('f-a', 'Oblasti mozku', false, [{ color: '#ff0000', name: 'Lalok' }]),
      ),
      { newId: counter() },
    );
    expect(r.otherTextures[0]!.id).toBe('t-a');
    expect(r.otherTextures[0]!.name).toBe('Oblasti mozku');
    expect(r.otherTextures[0]!.areas).toEqual(areas);
    expect(r.report).toEqual({ relinked: [], removed: [], added: [] });
  });

  it('a kept texture file with the same CSV reports nothing', () => {
    const r = relinkTextures(
      current,
      drafts(
        draft('f-main', 'main.jpg', true),
        draft('f-a', 'lebka.jpg', false, [
          { color: '#ff0000', name: 'Lalok' },
          { color: '#00ff00', name: 'Spánek' },
        ]),
        draft('f-b', 'kost.jpg', false, [{ color: '#0000ff', name: 'Hlavice' }]),
      ),
      { newId: counter() },
    );
    expect(r.report).toEqual({ relinked: [], removed: [], added: [] });
    expect(r.otherTextures.map((t) => t.areas.map((a) => a.areaId))).toEqual([['a-1', 'a-2'], ['b-1']]);
  });

  describe('areaMapping (MOD-031)', () => {
    const next = () =>
      drafts(
        draft('f-main', 'main.jpg', true),
        draft('g-a', 'lebka.jpg', false, [
          { color: '#ff0000', name: 'Lalok' },
          { color: '#0000ff', name: 'Spánková oblast' },
        ]),
        draft('g-b', 'kost.jpg', false, [{ color: '#00ffff', name: 'Krček' }]),
      );

    it('a removed area mapped to a new area of the same texture keeps its id', () => {
      const r = relinkTextures(current, next(), {
        newId: counter(),
        areaMapping: [{ fromAreaId: 'a-2', toColor: '#0000FF' }],
      });
      expect(r.mappingErrors).toEqual([]);
      expect(r.otherTextures[0]!.areas).toEqual([
        area('a-1', '#ff0000', 'Lalok'),
        area('a-2', '#0000ff', 'Spánková oblast'),
      ]);
      expect(r.report.removed).toEqual([{ textureId: 't-b', areaId: 'b-1', name: 'Hlavice' }]);
      expect(r.report.added).toEqual([{ textureId: 't-b', color: '#00ffff', name: 'Krček' }]);
      expect(r.report.relinked).toContainEqual({
        textureId: 't-a',
        areaId: 'a-2',
        changes: ['color', 'name', 'texture'],
      });
    });

    it('refuses a target in another texture, an unknown colour, a kept area and repeats', () => {
      const r = relinkTextures(current, next(), {
        newId: counter(),
        areaMapping: [
          { fromAreaId: 'a-2', toColor: '#00ffff' }, // the colour is new in kost.jpg, not in lebka.jpg
          { fromAreaId: 'b-1', toColor: '#123456' }, // no such colour
          { fromAreaId: 'a-1', toColor: '#0000ff' }, // a-1 is not removed (same colour)
          { fromAreaId: 'b-1', toColor: '#00ffff' }, // valid
          { fromAreaId: 'b-1', toColor: '#00ffff' }, // repeated
          { fromAreaId: 'zzz', toColor: '#00ffff' }, // unknown area
        ],
      });
      expect(r.mappingErrors.map((e) => e.index)).toEqual([0, 1, 2, 4, 5]);
    });

    it('DEVCR MINOR-1: one removed area mapped to two different new areas is refused the second time', () => {
      const two = drafts(
        draft('f-main', 'main.jpg', true),
        draft('g-a', 'lebka.jpg', false, [{ color: '#ff0000', name: 'Lalok' }]),
        draft('g-b', 'kost.jpg', false, [
          { color: '#00ffff', name: 'Krček' },
          { color: '#ffff00', name: 'Tělo' },
        ]),
      );
      const r = relinkTextures(current, two, {
        newId: counter(),
        areaMapping: [
          { fromAreaId: 'b-1', toColor: '#00ffff' },
          { fromAreaId: 'b-1', toColor: '#ffff00' },
        ],
      });
      expect(r.mappingErrors).toEqual([{ index: 1 }]);
      const ids = r.otherTextures[1]!.areas.map((a) => a.areaId);
      expect(ids.filter((id) => id === 'b-1')).toHaveLength(1);
    });

    it('refuses an area of a texture that does not pair (no same texture to map into)', () => {
      const r = relinkTextures(
        current,
        drafts(draft('f-main', 'main.jpg', true), draft('g-x', 'jina.jpg', false, [{ color: '#111111', name: 'X' }])),
        { newId: counter(), areaMapping: [{ fromAreaId: 'b-1', toColor: '#111111' }] },
      );
      expect(r.mappingErrors.map((e) => e.index)).toEqual([0]);
    });
  });
});

// ------------------------------------------------------------------------------------------------- properties

const hex = fc.integer({ min: 0, max: 0xffffff }).map((n) => `#${n.toString(16).padStart(6, '0')}`);
/** Areas with distinct colours and distinct normalized names (a CSV a teacher would write). */
const areaRows = fc
  .uniqueArray(fc.tuple(hex, fc.stringMatching(/^[A-Za-z]{1,8}$/)), {
    minLength: 1,
    maxLength: 12,
    selector: ([c]) => c,
  })
  .filter((rows) => new Set(rows.map(([, n]) => normalizeName(n))).size === rows.length)
  .map((rows) => rows.map(([color, name]) => ({ color, name })));

const withIds = (rows: Area[]) => rows.map((r, i) => area(`old-${i}`, r.color, r.name));
const one = (rows: Area[]) =>
  relinkTextures(
    { mainTexture: null, otherTextures: [texture('t-a', 'f-a', 'a.jpg', false, withIds(rows))] },
    drafts(null, draft('g-a', 'a.jpg', false, rows)),
    { newId: counter() },
  );

describe('properties (MOD-030)', () => {
  it('identity: the same CSV keeps every id', () => {
    fc.assert(
      fc.property(areaRows, (rows) => {
        expect(matchAreas(withIds(rows), rows)).toEqual(rows.map((_, i) => `old-${i}`));
        expect(one(rows).otherTextures[0]!.id).toBe('t-a');
      }),
    );
  });

  it('recolour only: every area keeps its id', () => {
    fc.assert(
      fc.property(areaRows, fc.integer({ min: 1, max: 0xfffff }), (rows, shift) => {
        const used = new Set(rows.map((r) => r.color));
        // New colours, distinct from each other and from every old one.
        const recoloured = rows.map((r, i) => {
          let n = (parseInt(r.color.slice(1), 16) + shift * (i + 1)) % 0x1000000;
          let color = `#${n.toString(16).padStart(6, '0')}`;
          while (used.has(color)) {
            n = (n + 1) % 0x1000000;
            color = `#${n.toString(16).padStart(6, '0')}`;
          }
          used.add(color);
          return { color, name: r.name };
        });
        expect(matchAreas(withIds(rows), recoloured)).toEqual(rows.map((_, i) => `old-${i}`));
      }),
    );
  });

  it('two rows of the same name without a colour pair: both new', () => {
    fc.assert(
      fc.property(areaRows, hex, hex, (rows, c1, c2) => {
        fc.pre(c1 !== c2 && !rows.some((r) => r.color === c1 || r.color === c2));
        const name = rows[0]!.name;
        const ids = matchAreas(withIds(rows), [...rows.slice(1), { color: c1, name }, { color: c2, name }]);
        expect(ids.slice(-2)).toEqual([null, null]);
        expect(ids).not.toContain('old-0');
      }),
    );
  });

  it('a permutation of the CSV rows keeps every id', () => {
    fc.assert(
      fc.property(
        areaRows.chain((rows) => fc.tuple(fc.constant(rows), fc.shuffledSubarray(rows, { minLength: rows.length }))),
        ([rows, shuffled]) => {
          const ids = matchAreas(withIds(rows), shuffled);
          shuffled.forEach((r, i) => expect(ids[i]).toBe(`old-${rows.indexOf(r)}`));
        },
      ),
    );
  });

  it('DEVCR MINOR-2: arbitrary CSVs with colliding names, both sides permuted: the same result per row, unique ids', () => {
    const hex = fc.constantFrom('#000001', '#000002', '#000003', '#000004', '#000005', '#000006');
    const nm = fc.constantFrom('A', 'a', 'B', 'b ', 'C', 'Č');
    const rows = fc.uniqueArray(fc.record({ color: hex, name: nm }), { maxLength: 6, selector: (r) => r.color });
    const permuted = rows.chain((b) => fc.tuple(fc.constant(b), fc.shuffledSubarray(b, { minLength: b.length })));
    fc.assert(
      fc.property(permuted, permuted, ([before, beforeP], [after, afterP]) => {
        const ids = (xs: Area[]) => xs.map((r) => ({ areaId: `id-${r.color}`, color: r.color, name: r.name }));
        const base = matchAreas(ids(before), after);
        const perm = matchAreas(ids(beforeP), afterP);
        const byColor = new Map(after.map((r, i) => [r.color, base[i]]));
        afterP.forEach((r, i) => expect(perm[i]).toBe(byColor.get(r.color)));
        const got = base.filter((x) => x !== null);
        expect(new Set(got).size).toBe(got.length);
      }),
      { numRuns: 2000 },
    );
  });

  it('DEVCR MAJOR-1: a kept texture file keeps its id whatever its label and file name, and whatever the others', () => {
    const label = fc.constantFrom('Oblasti', 'oblasti', 'Oblasti mozku', 'lebka', 'kost', 'X', '');
    const file = fc.constantFrom('lebka.jpg', 'kost.png', 'a.jpg', 'Oblasti.jpg');
    fc.assert(
      fc.property(
        label,
        file,
        label,
        file,
        fc.array(fc.tuple(label, file), { maxLength: 3 }),
        (l0, f0, l1, f1, others) => {
          const current = [
            { id: 't-kept', name: l0, textureFileId: 'f-kept', fileName: f0, isPrimary: false },
            ...others.map(([l, f], i) => ({
              id: `t-${i}`,
              name: l,
              textureFileId: `f-${i}`,
              fileName: f,
              isPrimary: false,
            })),
          ];
          const next = [
            ...others.map(([l, f], i) => ({ name: l, textureFileId: `g-${i}`, fileName: f, isPrimary: false })),
            { name: l1, textureFileId: 'f-kept', fileName: f1, isPrimary: false },
          ];
          const ids = matchTextures(current, next);
          expect(ids.at(-1)).toBe('t-kept');
          const got = ids.filter((x) => x !== null);
          expect(new Set(got).size).toBe(got.length);
        },
      ),
    );
  });

  it('ids stay unique within a texture whatever the CSV', () => {
    fc.assert(
      fc.property(areaRows, areaRows, (before, after) => {
        const r = relinkTextures(
          { mainTexture: null, otherTextures: [texture('t-a', 'f-a', 'a.jpg', false, withIds(before))] },
          drafts(null, draft('g-a', 'a.jpg', false, after)),
          { newId: counter() },
        );
        const ids = r.otherTextures[0]!.areas.map((a) => a.areaId);
        expect(new Set(ids).size).toBe(ids.length);
      }),
    );
  });
});
