import { describe, expect, it } from 'vitest';
import { blockDetail, compareChapters, summarize, takeAllOlder, takeOlder } from '../../src/compare/index.js';
import { doc, h, img, p, table } from '../../src/test/docs.js';
import type { ContentBlock } from '../../src/types.js';

const list = (id: string, ...items: string[]): ContentBlock => ({
  id,
  type: 'list',
  data: { style: 'unordered', items: items.map((content) => ({ content, items: [] })) },
});
const chapter = (...blocks: ContentBlock[]) => ({ content: doc(...blocks) });
const statuses = (older: ContentBlock[], newer: ContentBlock[]) =>
  compareChapters(chapter(...older), chapter(...newer)).blocks.map((b) => [b.id, b.status]);
const detail = (older: ContentBlock, newer: ContentBlock) =>
  blockDetail(compareChapters(chapter(older), chapter(newer)).blocks[0]!);

describe('blocks', () => {
  it('pairs by id, shows a removed block where it was and the moved one', () => {
    const older = [p('a', '1'), p('b', '2'), p('c', '3'), p('e', '5')];
    expect(statuses(older, [p('e', '5'), p('a', '1 ano'), p('c', '3'), p('d', '4')])).toEqual([
      ['e', 'moved'],
      ['a', 'changed'],
      ['b', 'removed'],
      ['c', 'unchanged'],
      ['d', 'added'],
    ]);
  });

  it('pairs a block with a new id by its equal text, otherwise removes and adds', () => {
    expect(statuses([p('a', 'stejný text')], [p('x', 'stejný text')])).toEqual([['x', 'unchanged']]);
    expect(statuses([p('a', 'jeden')], [p('x', 'druhý')])).toEqual([
      ['a', 'removed'],
      ['x', 'added'],
    ]);
  });
});

describe('inside a block', () => {
  it('a list by items', () => {
    const d = detail(list('l', 'kost pažní', 'kost loketní'), list('l', 'kost pažní', 'nová', 'kost loketní vlevo'));
    expect(d.kind === 'list' && d.items.map((i) => i.status)).toEqual(['same', 'added', 'changed']);
  });

  it('a table by rows and cells', () => {
    const rows = (content: string[][]) => table('t', { content });
    const d = detail(
      rows([
        ['Sval', 'Funkce'],
        ['biceps', 'ohýbá loket'],
      ]),
      rows([
        ['Sval', 'Funkce'],
        ['triceps', 'natahuje'],
        ['biceps', 'ohýbá loket silně'],
      ]),
    );
    expect(d.kind === 'table' && d.rows.map((r) => r.status)).toEqual(['same', 'added', 'changed']);
    expect(d.kind === 'table' && d.rows[2]!.cells.map((c) => c.wordsAdded)).toEqual([0, 1]);
    expect(d).toMatchObject({ wordsAdded: 3, wordsRemoved: 0 });
  });

  it('a picture by file, caption and alt', () => {
    const newer = img('i', 'lebka zboku', 'Obr. 2');
    newer.data.file = { imageId: '0123456789abcdef01234567' };
    const d = detail(img('i', 'lebka', 'Obr. 1'), newer);
    expect(d).toMatchObject({ kind: 'image', fields: ['file'], wordsAdded: 2, wordsRemoved: 1 });
  });

  it('a heading by text and level, code by lines, another type as a whole', () => {
    expect(detail(h('a', 2, 'Kost'), h('a', 3, 'Kost'))).toMatchObject({ kind: 'text', fields: ['level'] });
    const code = (text: string): ContentBlock => ({ id: 'c', type: 'code', data: { code: text } });
    const lines = detail(code('a\n  b\nc'), code('a\n    b\nc'));
    expect(lines.kind === 'text' && lines.text.segments.map((s) => s.kind)).toEqual([
      'same',
      'removed',
      'added',
      'same',
    ]);
    expect(detail(p('a', 'kost'), list('a', 'kost'))).toMatchObject({ fields: ['type'], wordsAdded: 1 });
  });
});

describe('subchapters and summary', () => {
  const older = {
    name: 'Kostra',
    content: doc(p('i', 'úvod'), h('h1', 1, 'Lebka'), p('a', 'a'), h('h2', 1, 'Páteř'), p('b', 'b'), p('c', 'c')),
    subchapterModels: { h1: 'm1' },
    mainAreas: [{ headingBlockId: 'h1', textureId: 't', areaId: 'x' }],
  };
  const newer = {
    name: 'Kostra člověka',
    content: doc(
      p('i', 'úvod'),
      h('h2', 1, 'Páteř'),
      p('b', 'b'),
      p('c', 'c'),
      h('h3', 1, 'Žebra'),
      p('d', 'dvě slova'),
    ),
    subchapterModels: { h3: 'm3' },
    mainAreas: [],
  };
  const diff = compareChapters(older, newer);

  it('says which are added and removed, each as one change', () => {
    expect(diff.subchapters.map((s) => [s.id, s.status, s.title.older, s.title.newer])).toEqual([
      [null, 'same', null, null],
      ['h1', 'removed', 'Lebka', null],
      ['h2', 'same', 'Páteř', 'Páteř'],
      ['h3', 'added', null, 'Žebra'],
    ]);
    expect(diff.subchapters[3]!.counts).toMatchObject({ added: 2 });
    expect(summarize(diff)).toEqual({
      changes: 3,
      subchapters: 2,
      wordsAdded: 3,
      wordsRemoved: 2,
      wordsApproximate: false,
    });
  });

  it('a caller with a smaller budget gets rough word counts of the blocks beyond it', () => {
    expect(summarize(diff, 0)).toMatchObject({ changes: 3, wordsApproximate: true });
  });

  it('the budget counts a long cell by its own length, not by the average of the table', () => {
    const sparse = (mark: string) =>
      doc(
        ...Array.from({ length: 10 }, (_, i) =>
          table(`t${i}`, { content: [[mark.repeat(2000), ...Array.from({ length: 199 }, () => '')]] }),
        ),
      );
    const long = compareChapters({ content: sparse('.') }, { content: sparse('!') });
    expect(summarize(long, 20_000_000).wordsApproximate).toBe(true);
  });

  it('a removed subchapter comes back with its model and area, the introduction keeps its own', () => {
    const taken = takeOlder(diff, newer, { kind: 'subchapter', id: 'h1' });
    expect(taken.subchapterModels).toEqual({ h1: 'm1', h3: 'm3' });
    expect(taken.mainAreas).toEqual(older.mainAreas);
    expect(takeAllOlder(diff, newer)).toEqual(older);
  });

  it('a moved subchapter is one change, the shorter one moves', () => {
    const one = [h('h1', 1, 'Kost'), p('a', 'a'), p('b', 'b')];
    const two = [h('h2', 1, 'Sval'), p('c', 'c')];
    const moved = compareChapters(chapter(...one, ...two), chapter(...two, ...one));
    expect(moved.subchapters.map((s) => [s.id, s.status])).toEqual([
      ['h2', 'moved'],
      ['h1', 'same'],
    ]);
    expect(summarize(moved)).toMatchObject({ changes: 1, subchapters: 1 });
  });

  it('compares models and areas only when both sides say them', () => {
    const bare = compareChapters({ content: older.content }, older);
    expect(bare.subchapters.every((s) => !s.model && !s.mainArea)).toBe(true);
  });
});

describe('malformed content', () => {
  const bad: unknown[] = [
    undefined,
    null,
    7,
    'text',
    {},
    { blocks: 'x' },
    { blocks: [null, 1, 'x', [], {}, { id: 'a' }, { id: 'a', type: 'paragraph' }] },
    { blocks: [{ id: 'a', type: 'list', data: { items: [null, 1, { items: 'x' }] } }] },
    { blocks: [{ id: 'a', type: 'table', data: { content: [null, [1, null]] } }] },
    {
      blocks: [
        { id: 'a', type: 'nothing', data: { text: 5 } },
        { type: 'header', data: { level: 1 } },
      ],
    },
    { blocks: [{ id: 'a', type: 'image', data: null }] },
  ];

  it('never throws', () => {
    for (const a of bad) {
      for (const b of bad) {
        const diff = compareChapters({ content: a }, { content: b });
        diff.blocks.forEach(blockDetail);
        summarize(diff);
        takeAllOlder(diff, { content: b });
        takeOlder(diff, { content: b }, { kind: 'subchapter', id: null });
      }
    }
  });
});
