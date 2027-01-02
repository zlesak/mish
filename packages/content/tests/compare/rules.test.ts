import { describe, expect, it } from 'vitest';
import {
  blockDetail,
  compareChapters,
  diffInline,
  isSameChapter,
  summarize,
  type BlockDetail,
} from '../../src/compare/index.js';
import { alignParts, type Part } from '../../src/compare/parts.js';
import { tokens } from '../../src/compare/words.js';
import { doc, h, img, p, table } from '../../src/test/docs.js';
import type { ContentBlock } from '../../src/types.js';

const chapter = (...blocks: ContentBlock[]) => ({ content: doc(...blocks) });
const compare = (older: ContentBlock[], newer: ContentBlock[]) => compareChapters(chapter(...older), chapter(...newer));
const detail = (older: ContentBlock, newer: ContentBlock) => blockDetail(compare([older], [newer]).blocks[0]!);
const part = (text: string): Part => ({ key: text, words: () => tokens(text, true) });
const list = (...items: unknown[]) =>
  ({ id: 'l', type: 'list', data: { style: 'unordered', items } }) as unknown as ContentBlock;

describe('pairing of rows and items', () => {
  it('is mirrored where two pairings are as good', () => {
    const a = ['1 2', '3 4'].map(part);
    const b = ['3 5', '1 6'].map(part);
    const back = alignParts(b, a).map(([i, j]) => [j, i]);
    const sorted = (pairs: unknown[]) => pairs.map((x) => JSON.stringify(x)).sort();
    expect(sorted(back)).toEqual(sorted(alignParts(a, b)));
  });

  it('needs enough shared words', () => {
    expect(alignParts([part('a b c d e')], [part('a f g h i')])).toEqual([
      [0, null],
      [null, 0],
    ]);
    expect(alignParts([part('a b c d')], [part('a b g h')])).toEqual([[0, 0]]);
  });

  it('says an item changed when only its depth did', () => {
    const inner = { content: 'dva', items: [] };
    const d = detail(list({ content: 'jedna', items: [] }, inner), list({ content: 'jedna', items: [inner] }));
    expect(d.kind === 'list' && d.items.map((i) => i.status)).toEqual(['same', 'changed']);
  });
});

describe('places and counts', () => {
  it('prefers the blocks that stayed in their subchapter', () => {
    const [a, b, y] = [h('A', 1, 'A'), h('B', 1, 'B'), p('y', 'y')];
    const xs = [p('x1', '1'), p('x2', '2'), p('x3', '3')];
    const diff = compare([a, ...xs, b, y], [a, b, ...xs, y]);
    expect(diff.blocks.filter((e) => e.moved).map((e) => e.id)).toEqual(['x1', 'x2', 'x3']);
  });

  it('counts a block changed and moved in both', () => {
    const diff = compare([p('a', '1'), p('b', '2'), p('c', '3')], [p('c', 'tři'), p('a', '1'), p('b', '2')]);
    expect(diff.subchapters[0]!.counts).toEqual({ changed: 1, added: 0, removed: 0, moved: 1 });
  });

  it('counts another model and another main area as changes', () => {
    const blocks = chapter(h('A', 1, 'A'));
    const area = (areaId: string) => [{ headingBlockId: 'A', textureId: 't', areaId }];
    const diff = compareChapters(
      { ...blocks, subchapterModels: { A: 'm1' }, mainAreas: area('a') },
      { ...blocks, subchapterModels: { A: 'm2' }, mainAreas: area('b') },
    );
    expect(summarize(diff)).toMatchObject({ changes: 2, subchapters: 1 });
  });

  it('ignores the order of keys and the ids, but not the name', () => {
    const flipped = { data: { text: 'a' }, type: 'paragraph', id: 'z' } as ContentBlock;
    expect(isSameChapter(compare([p('a', 'a')], [flipped]))).toBe(true);
    const named = compareChapters({ ...chapter(), name: 'a' }, { ...chapter(), name: 'b' });
    expect(isSameChapter(named)).toBe(false);
  });
});

describe('a changed block always says what differs', () => {
  const marked = (d: BlockDetail) => d.fields;

  it('for differences in whitespace and empty cells only', () => {
    expect(marked(detail(p('a', 'a b'), p('a', 'a\u00a0b')))).toEqual(['text']);
    expect(marked(detail(p('a', 'dvě  mezery'), p('a', 'dvě mezery')))).toEqual(['text']);
    expect(marked(detail(img('i', 'a b'), img('i', 'a  b')))).toEqual(['alt']);
    const rows = (content: string[][]) => table('t', { content });
    expect(marked(detail(rows([['a']]), rows([['a', '']])))).toEqual(['content']);
    const tuned = { ...p('a', 'x'), tunes: { align: 'right' } } as unknown as ContentBlock;
    expect(marked(detail(p('a', 'x'), tuned))).toEqual(['block']);
  });

  it('for a type named like a property of every object', () => {
    const block = (n: number) => ({ id: 'a', type: 'toString', data: { a: n } }) as unknown as ContentBlock;
    expect(marked(detail(block(1), block(2)))).toEqual(['a']);
    const other = (n: number) => ({ id: 'a', type: 'constructor', data: { a: n } }) as unknown as ContentBlock;
    expect(marked(detail(other(1), other(2)))).toEqual(['a']);
  });
});

describe('long and unusual texts', () => {
  const words = (length: number) => Array.from({ length }, (_, i) => `w${i}`);

  it.each([1000, 1002, 3000])('counts two changed words of %i as two', (length) => {
    const newer = words(length);
    newer[0] = 'Z';
    newer[length - 1] = 'Y';
    const diff = diffInline(words(length).join(' '), newer.join(' '));
    expect(diff).toMatchObject({ rewritten: false, wordsAdded: 2, wordsRemoved: 2 });
  });

  it('keeps a flag whole', () => {
    const diff = diffInline('🇨🇿', '🇨🇭');
    expect(diff.segments.flatMap((s) => [...s.older, ...s.newer]).map((t) => t.text)).toEqual(['🇨🇿', '🇨🇭']);
  });

  it('counts the cells of a large table toward that budget', () => {
    const cells = (word: string) =>
      table('t', {
        content: Array.from({ length: 200 }, () => Array.from({ length: 20 }, () => `${word} `.repeat(300))),
      });
    expect(summarize(compare([cells('a')], [cells('b')])).wordsApproximate).toBe(true);
  });

  it('counts roughly, and says so, beyond the budget of a summary', () => {
    const blocks = (end: string) =>
      Array.from({ length: 400 }, (_, i) => p(`p${i}`, `slovo${end} ${'.,'.repeat(600)}`));
    const huge = summarize(compare(blocks('a'), blocks('b')));
    expect(huge).toMatchObject({ changes: 400, wordsAdded: 400, wordsRemoved: 400, wordsApproximate: true });
    expect(summarize(compare([p('a', 'jeden')], [p('a', 'dva')])).wordsApproximate).toBe(false);
  });
});
