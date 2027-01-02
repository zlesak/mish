// Taking into a draft that went on since the comparison, and the rules a saved chapter has for its headings.
import { describe, expect, it } from 'vitest';
import { compareChapters, takeAllOlder, takeOlder, type CompareSide } from '../../src/compare/index.js';
import { doc, h, p } from '../../src/test/docs.js';
import type { ContentBlock } from '../../src/types.js';

const chapter = (...blocks: ContentBlock[]) => ({ content: doc(...blocks) });
const blocksOf = (side: CompareSide) => (side.content as { blocks: ContentBlock[] }).blocks;

describe('a subchapter that moved', () => {
  const older = chapter(h('A', 1, 'A'), p('a', 'alfa'), h('B', 1, 'B'), p('b', 'beta'), p('c', 'c'));
  const newer = chapter(h('B', 1, 'B'), p('b', 'beta'), p('c', 'c'), h('A', 1, 'A'), p('a', 'alfa NEW'));
  const diff = compareChapters(older, newer);

  it('keeps a changed block in it when only the block is taken', () => {
    const taken = takeOlder(diff, newer, { kind: 'block', id: 'a' });
    expect(blocksOf(taken)).toEqual([h('B', 1, 'B'), p('b', 'beta'), p('c', 'c'), h('A', 1, 'A'), p('a', 'alfa')]);
  });

  it('goes back as a whole, and a block only moved keeps what the draft says', () => {
    const draft = chapter(h('B', 1, 'B'), p('b', 'beta'), p('c', 'c'), h('A', 1, 'A nyní'), p('a', 'alfa NEW'));
    const taken = takeOlder(diff, draft, { kind: 'subchapter', id: 'A' });
    expect(blocksOf(taken)).toEqual([h('A', 1, 'A nyní'), p('a', 'alfa'), h('B', 1, 'B'), p('b', 'beta'), p('c', 'c')]);
  });
});

describe('a draft edited meanwhile', () => {
  const older = chapter(h('A', 1, 'A'), p('x', 'x'), p('y', 'old'), p('z', 'z'));
  const newer = chapter(h('A', 1, 'A'), p('x', 'x'), p('y', 'new'), p('z', 'z'));
  const diff = compareChapters(older, newer);

  it('keeps edits of unchanged blocks and their deletion on a subchapter take', () => {
    const draft = chapter(h('A', 1, 'A'), p('x', 'x dnes'), p('y', 'new'));
    const taken = takeOlder(diff, draft, { kind: 'subchapter', id: 'A' });
    expect(blocksOf(taken)).toEqual([h('A', 1, 'A'), p('x', 'x dnes'), p('y', 'old')]);
  });

  it('keeps the edit of a moved block on a block take and does not bring it back once deleted', () => {
    const moved = compareChapters(
      chapter(p('a', '1'), p('b', '2'), p('c', '3')),
      chapter(p('c', '3'), p('a', '1'), p('b', '2')),
    );
    const target = { kind: 'block', id: 'c' } as const;
    const edited = takeOlder(moved, chapter(p('c', 'tři'), p('a', '1'), p('b', '2')), target);
    expect(blocksOf(edited)).toEqual([p('a', '1'), p('b', '2'), p('c', 'tři')]);
    const deleted = takeOlder(moved, chapter(p('a', '1'), p('b', '2')), target);
    expect(blocksOf(deleted)).toEqual([p('a', '1'), p('b', '2')]);
  });
});

describe('models and main areas after a take', () => {
  const area = (headingBlockId: string) => ({ headingBlockId, textureId: 't', areaId: 'x' });

  it('stay only under level-1 headings', () => {
    const older = { ...chapter(h('k', 2, 'T')), subchapterModels: {}, mainAreas: [] };
    const newer = { ...chapter(h('z', 1, 'T')), subchapterModels: { z: 'm2' }, mainAreas: [area('z')] };
    const diff = compareChapters(older, newer);
    expect(takeAllOlder(diff, newer)).toEqual(older);
    const block = takeOlder(diff, newer, { kind: 'block', id: 'z' });
    expect(block.subchapterModels).toEqual({});
    expect(block.mainAreas).toEqual([]);
  });

  it('come back with a heading that a block take makes level 1 again', () => {
    for (const draftBlocks of [[h('k', 2, 'T')], []]) {
      const older = { ...chapter(h('k', 1, 'T')), subchapterModels: { k: 'm1' }, mainAreas: [area('k')] };
      const newer = { ...chapter(...draftBlocks), subchapterModels: {}, mainAreas: [] };
      const taken = takeOlder(compareChapters(older, newer), newer, { kind: 'block', id: 'k' });
      expect(taken).toEqual(older);
    }
  });

  it('are left to the subchapter take while the heading stays', () => {
    const older = { ...chapter(h('k', 1, 'T')), subchapterModels: { k: 'm1' } };
    const newer = { ...chapter(h('k', 1, 'U')), subchapterModels: { k: 'm2' } };
    const diff = compareChapters(older, newer);
    expect(takeOlder(diff, newer, { kind: 'block', id: 'k' }).subchapterModels).toEqual({ k: 'm2' });
    expect(takeOlder(diff, newer, { kind: 'subchapter', id: 'k' }).subchapterModels).toEqual({ k: 'm1' });
  });

  it('keep the heading id that is in the draft', () => {
    const older = { ...chapter(h('k', 1, 'T'), p('a', '1')), subchapterModels: { k: 'm1' } };
    const newer = { ...chapter(h('z', 1, 'T'), p('a', '2')), subchapterModels: { z: 'm2' } };
    const taken = takeOlder(compareChapters(older, newer), newer, { kind: 'subchapter', id: 'z' });
    expect(blocksOf(taken).map((b) => b.id)).toEqual(['z', 'a']);
    expect(taken.subchapterModels).toEqual({ z: 'm1' });
  });

  it('work for a heading called __proto__', () => {
    const older = {
      ...chapter(h('__proto__', 1, 'A')),
      subchapterModels: JSON.parse('{"__proto__":"m1"}') as Record<string, string>,
    };
    const newer = { ...chapter(h('__proto__', 1, 'A')), subchapterModels: {} };
    const taken = takeAllOlder(compareChapters(older, newer), newer);
    expect(Object.entries(taken.subchapterModels!)).toEqual([['__proto__', 'm1']]);
  });
});
