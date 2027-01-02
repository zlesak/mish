// One hang guard for the largest chapter (2000 blocks, 2 MiB), several tens of times the measured time: a runner that
// runs other work beside it is slower by an order of magnitude. What bounds the work is proved in summary.test.ts.
import { describe, expect, it } from 'vitest';
import { compareChapters, summarize } from '../../src/compare/index.js';
import { doc, h, p } from '../../src/test/docs.js';
import type { ContentBlock } from '../../src/types.js';
import { ciMs } from '../scaling.js';

const word = (n: number) => ['sval', 'kost', 'žíla', 'kloub', 'nerv', 'šlacha', 'čéška'][n % 7]! + (n % 113);
const sentence = (seed: number, length: number) => Array.from({ length }, (_, i) => word(seed * 31 + i * 17)).join(' ');

/** About 1.9 MB: 2000 blocks, forty subchapters. */
const large = (edit: number): ContentBlock[] =>
  Array.from({ length: 2000 }, (_, i) =>
    i % 50 === 0 ? h(`h${i}`, 1, `Kapitola ${i}`) : p(`p${i}`, sentence(i + edit, 100)),
  );

describe('time of the largest chapter', () => {
  const limit = ciMs(20_000);

  it(
    'every block changed and reversed, counted as a save counts it',
    () => {
      const older = { content: doc(...large(0)) };
      const newer = { content: doc(...large(1).reverse()) };
      const start = performance.now();
      const summary = summarize(compareChapters(older, newer), 20_000_000);
      const ms = performance.now() - start;
      console.info(`2000 blocks, all changed and reversed: ${ms.toFixed(0)} ms`);
      expect(summary.wordsApproximate).toBe(true);
      expect(ms).toBeLessThan(limit);
    },
    2 * limit,
  );
});
