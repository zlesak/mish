// What a summary may cost, by counted work and not by the clock: the server asks for a small budget because it does
// nothing else while it counts. Only the word comparison is budgeted; reading the two states grows with their size,
// which the content limits bound.
import { describe, expect, it, vi } from 'vitest';
import { compareChapters, summarize } from '../../src/compare/index.js';
import { blockDetail } from '../../src/compare/detail.js';
import { alignParts, MAX_SIMILAR } from '../../src/compare/parts.js';
import { doc, table } from '../../src/test/docs.js';

vi.mock('../../src/compare/detail.js', { spy: true });

describe('the work of a summary', () => {
  it('compares the words of only as many blocks as the budget pays for', () => {
    // 2000 × 2000 words of one cell: 4 million units a table, whatever the 199 empty cells beside it.
    const tables = (mark: string) =>
      doc(
        ...Array.from({ length: 20 }, (_, i) =>
          table(`t${i}`, { content: [[mark.repeat(2000), ...Array.from({ length: 199 }, () => '')]] }),
        ),
      );
    const diff = compareChapters({ content: tables('.') }, { content: tables('!') });
    vi.mocked(blockDetail).mockClear();
    expect(summarize(diff, 20_000_000).wordsApproximate).toBe(true);
    expect(blockDetail).toHaveBeenCalledTimes(4);
  });

  it('does not look for similar rows among more than MAX_SIMILAR of them', () => {
    const words = vi.fn(() => []);
    const parts = (side: string) => Array.from({ length: MAX_SIMILAR + 1 }, (_, i) => ({ key: `${side}${i}`, words }));
    expect(alignParts(parts('a'), parts('b'))).toHaveLength(MAX_SIMILAR + 1);
    expect(words).not.toHaveBeenCalled();
  });
});
