import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  compareChapters,
  isSameChapter,
  summarize,
  takeAllOlder,
  takeOlder,
  type ChapterDiff,
  type CompareSide,
  type TakeTarget,
} from '../../src/compare/index.js';
import { doc, h, p } from '../../src/test/docs.js';
import { states } from './generate.js';

const RUNS = 1500;
const blocksOf = (side: CompareSide) => (side.content as { blocks: unknown[] }).blocks;
const areas = (side: CompareSide) => [...(side.mainAreas ?? [])].map((a) => JSON.stringify(a)).sort();

/** Every block and subchapter that can be taken, in the order given by `order`. */
function targets(diff: ChapterDiff, order: readonly number[]): TakeTarget[] {
  const all: TakeTarget[] = [
    ...diff.blocks.map((b) => ({ kind: 'block' as const, id: b.id })),
    ...diff.subchapters.map((s) => ({ kind: 'subchapter' as const, id: s.id })),
    { kind: 'name' },
  ];
  return all
    .map((target, i) => ({ target, key: order[i % order.length]! * 31 + ((i * order[0]!) % 97) }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.target);
}

describe('take the older', () => {
  it('everything gives back exactly the older state', () => {
    fc.assert(
      fc.property(states, ([older, newer]) => {
        const taken = takeAllOlder(compareChapters(older, newer), newer);
        expect(taken.content).toEqual(older.content);
        expect(taken.name).toBe(older.name);
        expect(taken.subchapterModels).toEqual(older.subchapterModels);
        expect(areas(taken)).toEqual(areas(older));
      }),
      { numRuns: RUNS },
    );
  });

  it('block by block and subchapter by subchapter, in any order, gives the older blocks', () => {
    fc.assert(
      fc.property(states, fc.array(fc.nat(1000), { minLength: 1, maxLength: 30 }), ([older, newer], order) => {
        const diff = compareChapters(older, newer);
        const result = targets(diff, order).reduce((draft, target) => takeOlder(diff, draft, target), newer);
        // A block whose text the take leaves alone keeps the id it has now.
        const kept = new Map(
          diff.blocks
            .filter((b) => b.status === 'unchanged' || b.status === 'moved')
            .filter((b) => b.olderId !== null && b.newerId !== null)
            .map((b) => [b.olderId, b.newerId]),
        );
        const now = (id: string | null) => (id === null ? null : (kept.get(id) ?? id));
        const wanted = (blocksOf(older) as { id: string }[]).map((b) => ({ ...b, id: now(b.id) }));
        expect(blocksOf(result)).toEqual(wanted);
        expect(result.name).toBe(older.name);
        expect(result.subchapterModels).toEqual(
          Object.fromEntries(Object.entries(older.subchapterModels!).map(([id, model]) => [now(id), model])),
        );
        const moved = older.mainAreas!.map((a) => ({ ...a, headingBlockId: now(a.headingBlockId) }));
        expect(areas(result)).toEqual(areas({ ...older, mainAreas: moved }));
      }),
      { numRuns: RUNS },
    );
  });

  it('leaves the draft as it is and a second take changes nothing', () => {
    fc.assert(
      fc.property(states, fc.nat(), ([older, newer], pick) => {
        const diff = compareChapters(older, newer);
        const before = structuredClone(newer);
        const all = targets(diff, [pick % 1000]);
        const target = all[pick % all.length]!;
        const once = takeOlder(diff, newer, target);
        expect(newer).toEqual(before);
        expect(takeOlder(diff, once, target)).toEqual(once);
      }),
      { numRuns: RUNS },
    );
  });

  it('one block keeps what else the draft has', () => {
    const older = { content: doc(p('a', 'jedna'), p('b', 'dvě'), p('c', 'tři')) };
    const newer = { content: doc(p('a', 'Jedna'), p('c', 'tři')) };
    const draft = { content: doc(p('a', 'Jedna'), p('c', 'tři'), p('z', 'nový')) };
    const taken = takeOlder(compareChapters(older, newer), draft, { kind: 'block', id: 'b' });
    expect(blocksOf(taken)).toEqual([p('a', 'Jedna'), p('b', 'dvě'), p('c', 'tři'), p('z', 'nový')]);
  });

  it('a moved subchapter goes back with its blocks in one take', () => {
    const one = [h('h1', 1, 'Kost'), p('a', 'a'), p('b', 'b')];
    const two = [h('h2', 1, 'Sval'), p('c', 'c')];
    const diff = compareChapters({ content: doc(...one, ...two) }, { content: doc(...two, ...one) });
    const taken = takeOlder(diff, { content: doc(...two, ...one) }, { kind: 'subchapter', id: 'h2' });
    expect(blocksOf(taken)).toEqual([...one, ...two]);
  });

  it('compares nothing of a chapter with itself', () => {
    fc.assert(
      fc.property(states, ([a]) => {
        const diff = compareChapters(a, structuredClone(a));
        expect(isSameChapter(diff)).toBe(true);
        expect(summarize(diff)).toEqual({
          changes: 0,
          subchapters: 0,
          wordsAdded: 0,
          wordsRemoved: 0,
          wordsApproximate: false,
        });
      }),
      { numRuns: RUNS },
    );
  });

  it('is mirrored when the sides are swapped', () => {
    const swapped = { added: 'removed', removed: 'added' } as Record<string, string>;
    fc.assert(
      fc.property(states, ([a, b]) => {
        const there = compareChapters(a, b);
        const back = compareChapters(b, a);
        const blocks = (diff: ChapterDiff, mirror: boolean) =>
          diff.blocks
            .map((x) => {
              const ids = mirror ? [x.newerId, x.olderId] : [x.olderId, x.newerId];
              const status = mirror ? (swapped[x.status] ?? x.status) : x.status;
              return JSON.stringify([...ids, status, x.moved, x.withSubchapter]);
            })
            .sort();
        expect(blocks(back, false)).toEqual(blocks(there, true));
        const one = summarize(there);
        const two = summarize(back);
        expect(two).toEqual({ ...one, wordsAdded: one.wordsRemoved, wordsRemoved: one.wordsAdded });
      }),
      { numRuns: RUNS },
    );
  });

  it('is deterministic and survives JSON', () => {
    fc.assert(
      fc.property(states, ([a, b]) => {
        const diff = compareChapters(a, b);
        const again = compareChapters(structuredClone(a), structuredClone(b));
        expect(again).toEqual(diff);
        const sent = JSON.parse(JSON.stringify(diff)) as ChapterDiff;
        expect(takeAllOlder(sent, b).content).toEqual(a.content);
      }),
      { numRuns: 300 },
    );
  });
});
