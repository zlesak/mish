// Hang guards for the largest chapter (2000 blocks, 2 MiB): the bounds are several times the measured times, and CPU
// contention on CI is covered by `ciMs`.
import { describe, expect, it } from 'vitest';
import { blockDetail, compareChapters, summarize } from '../../src/compare/index.js';
import { doc, h, p, table } from '../../src/test/docs.js';
import type { ContentBlock } from '../../src/types.js';
import { ciMs } from '../scaling.js';

const word = (n: number) => ['sval', 'kost', 'žíla', 'kloub', 'nerv', 'šlacha', 'čéška'][n % 7]! + (n % 113);
const sentence = (seed: number, length: number) => Array.from({ length }, (_, i) => word(seed * 31 + i * 17)).join(' ');

/** About 1.9 MB: 2000 blocks, forty subchapters. */
const large = (edit: (i: number) => number): ContentBlock[] =>
  Array.from({ length: 2000 }, (_, i) =>
    i % 50 === 0 ? h(`h${i}`, 1, `Kapitola ${i}`) : p(`p${i}`, sentence(i + edit(i), 100)),
  );

function timed<T>(label: string, work: () => T): [T, number] {
  const start = performance.now();
  const result = work();
  const ms = performance.now() - start;
  console.info(`${label}: ${ms.toFixed(0)} ms`);
  return [result, ms];
}

describe('time of the largest chapter', () => {
  const older = { content: doc(...large(() => 0)) };

  it('which blocks differ, then the words of every one', () => {
    const newer = { content: doc(...large((i) => (i % 10 === 3 ? 1 : 0))) };
    console.info(`size ${(JSON.stringify(older.content).length / 1024 / 1024).toFixed(2)} MB`);
    const [diff, cheap] = timed('2000 blocks, 200 changed: blocks', () => compareChapters(older, newer));
    const [, words] = timed('2000 blocks, 200 changed: words', () => summarize(diff));
    expect(cheap).toBeLessThan(ciMs(2000));
    expect(words).toBeLessThan(ciMs(4000));
  });

  it('every block changed and reversed', () => {
    const newer = { content: doc(...large(() => 1).reverse()) };
    const [diff, cheap] = timed('2000 blocks, all changed and reversed: blocks', () => compareChapters(older, newer));
    const [, words] = timed('2000 blocks, all changed and reversed: words', () => summarize(diff));
    expect(cheap).toBeLessThan(ciMs(3000));
    expect(words).toBeLessThan(ciMs(15_000));
  });

  it('a table of 200 rows, all different', () => {
    const rows = (seed: number) =>
      table('t', {
        content: Array.from({ length: 200 }, (_, r) =>
          Array.from({ length: 5 }, (_, c) => sentence(seed + r * 5 + c, 6)),
        ),
      });
    const diff = compareChapters({ content: doc(rows(1)) }, { content: doc(rows(5000)) });
    const [, ms] = timed('200 rows all different', () => blockDetail(diff.blocks[0]!));
    expect(ms).toBeLessThan(ciMs(2000));
  });
});
