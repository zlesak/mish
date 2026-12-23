import 'reflect-metadata';
import type { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { ChapterContent } from '@mish/content';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { CHAPTERS_COLLECTION } from '../../../src/modules/chapters/chapter';
import { areaIdOf, modelAreas as m } from '../../shared/areas.fixture';
import { lostLinks, ModelChapterAreaLinksImpl } from '../../../src/modules/chapters/model-area-links';

// The `models` port ModelChapterAreaLinks (MOD-019, V11-9): area links of chapters that a model file replacement
// would leave without a target. Only links that work now and break count; links to other models never do.

// CH-037: links name the stable area id (the fixtures derive it from the colour).
const area = (modelId: string, textureId: string, color: string, text: string) =>
  `<mark class="texture-link" data-model-id="${modelId}" data-texture-id="${textureId}" data-area-id="${areaIdOf(color)}">${text}</mark>`;
const doc = (...texts: string[]): ChapterContent => ({
  blocks: texts.map((text, i) => ({ id: `p${i}`, type: 'paragraph', data: { text } })),
});

const before = m({ T: ['#aabbcc', '#112233'], U: ['#00ff00'] });
const content = doc(
  `Kost ${area('m-1', 'T', '#aabbcc', 'čelní')} a ${area('m-1', 'T', '#112233', 'temenní')}.`,
  `${area('m-1', 'U', '#00ff00', 'krk')} ${area('m-1', 'T', '#aabbcc', 'znovu')}`,
  // Broken already, and a link to another model: neither is this replacement's doing.
  `${area('m-1', 'T', '#999999', 'rozbitý')} ${area('m-2', 'T', '#aabbcc', 'cizí')}`,
);

describe('lostLinks (MOD-019)', () => {
  it('MOD-019: a removed area loses its links (both uses), the others stay', () => {
    expect(lostLinks(content, 'm-1', before, m({ T: ['#112233'], U: ['#00ff00'] }))).toBe(2);
  });

  it('MOD-019: a removed texture loses every link to it', () => {
    expect(lostLinks(content, 'm-1', before, m({ U: ['#00ff00'] }))).toBe(3);
  });

  it('MOD-019: no change, or a new area added → 0; an already broken link that a new area fixes is not negative', () => {
    expect(lostLinks(content, 'm-1', before, before)).toBe(0);
    // CH-037: a recolour keeping the id breaks no link
    const recoloured = { ...before, T: before['T']!.map((a) => ({ ...a, color: '#ffffff', name: 'nový' })) };
    expect(lostLinks(content, 'm-1', before, recoloured)).toBe(0);
    expect(lostLinks(content, 'm-1', before, m({ T: ['#aabbcc', '#112233', '#999999'], U: ['#00ff00'] }))).toBe(0);
  });
});

describe('lostLinks: main areas of subchapters (CH-051)', () => {
  const main = (color: string, headingBlockId: string | null) => ({
    headingBlockId,
    textureId: 'T',
    areaId: areaIdOf(color),
  });

  it('a removed main area counts like a link, a main area of another model does not', () => {
    const chapter = { mainModelId: 'm-1', mainAreas: [main('#aabbcc', null)] };
    expect(lostLinks(doc('text'), 'm-1', before, m({ T: ['#112233'] }), chapter)).toBe(1);
    expect(lostLinks(doc('text'), 'm-1', before, before, chapter)).toBe(0);
    expect(lostLinks(doc('text'), 'm-1', before, m({ T: [] }), { ...chapter, mainModelId: 'm-2' })).toBe(0);
  });
});

describe('ModelChapterAreaLinksImpl over the chapters collection', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await testDatabase(inject('mongoUrl'));
    await t.db.collection(CHAPTERS_COLLECTION).insertMany([
      { _id: 'ch-1', name: 'Mozek', nameKey: 'mozek', content, modelIds: ['m-1', 'm-2'] },
      { _id: 'ch-2', name: '', nameKey: '', content, modelIds: ['m-1'] },
      { _id: 'ch-3', name: 'Beze ztrát', nameKey: 'beze', content: doc('text'), modelIds: ['m-1'] },
      { _id: 'ch-4', name: 'Jiný model', nameKey: 'jiny', content, modelIds: ['m-2'] },
    ] as never[]);
  });
  afterAll(async () => {
    await t.close();
  });

  it('MOD-019: chapters over the model with lost links; an unnamed chapter is null (MOD-011); other models ignored', async () => {
    const impl = new ModelChapterAreaLinksImpl({ db: () => t.db } as unknown as MongoClient);
    expect(await impl.areaLinksLost('m-1', before, m({ U: ['#00ff00'] }))).toEqual([
      { chapterId: 'ch-2', name: null, links: 3 },
      { chapterId: 'ch-1', name: 'Mozek', links: 3 },
    ]);
    expect(await impl.areaLinksLost('m-1', before, before)).toEqual([]);
  });
});

describe('ModelChapterAreaLinksImpl: a chapter with only a main area (CH-051)', () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await testDatabase(inject('mongoUrl'));
    const main = { headingBlockId: 'h1', textureId: 'T', areaId: areaIdOf('#aabbcc') };
    const content = {
      blocks: [{ id: 'h1', type: 'header' as const, data: { text: 'A', level: 1 as const } }],
    };
    const base = { content, mainModelId: 'm-2', modelIds: ['m-2', 'm-1'], mainAreas: [main] };
    await t.db.collection(CHAPTERS_COLLECTION).insertMany([
      // The subchapter shows m-1 by its own model: the area is lost with it.
      {
        _id: 'ch-own',
        name: 'Vlastní',
        nameKey: 'a',
        ...base,
        subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-1' }],
      },
      // The same entry over the default m-2 is not this replacement's doing.
      { _id: 'ch-default', name: 'Výchozí', nameKey: 'b', ...base, subchapterModels: [] },
    ] as never[]);
  });
  afterAll(async () => {
    await t.close();
  });

  it('is in the preview of the replacement', async () => {
    const impl = new ModelChapterAreaLinksImpl({ db: () => t.db } as unknown as MongoClient);
    expect(await impl.areaLinksLost('m-1', before, m({ T: ['#112233'] }))).toEqual([
      { chapterId: 'ch-own', name: 'Vlastní', links: 1 },
    ]);
  });
});
