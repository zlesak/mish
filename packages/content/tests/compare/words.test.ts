import { describe, expect, it } from 'vitest';
import { diffInline, MAX_CELLS, type TextDiff } from '../../src/compare/index.js';
import { area } from '../../src/test/docs.js';

const words = (diff: TextDiff) =>
  diff.segments.map((s) => [s.kind, (s.kind === 'added' ? s.newer : s.older).map((t) => t.text).join(' ')]);

describe('words of a text', () => {
  it('names additions and removals, punctuation apart from words', () => {
    expect(words(diffInline('Sval ohýbá kyčel.', 'Sval silně ohýbá koleno.'))).toEqual([
      ['same', 'Sval'],
      ['added', 'silně'],
      ['same', 'ohýbá'],
      ['removed', 'kyčel'],
      ['added', 'koleno'],
      ['same', '.'],
    ]);
  });

  it('never splits a letter from its accent, precomposed or combining', () => {
    const decomposed = 'žíla čéška'.normalize('NFD');
    const diff = diffInline(decomposed, `${decomposed} ${'řez'.normalize('NFD')}`);
    for (const segment of diff.segments) {
      for (const piece of [...segment.older, ...segment.newer]) expect(piece.text).not.toMatch(/^\p{M}/u);
    }
    expect(diff.wordsAdded).toBe(1);
    expect(words(diffInline('čelo', 'celo'))).toEqual([
      ['removed', 'čelo'],
      ['added', 'celo'],
    ]);
  });

  it('a change of format or of a link target is its own kind', () => {
    expect(words(diffInline('malý sval', 'malý <b>sval</b>'))).toEqual([
      ['same', 'malý'],
      ['format', 'sval'],
    ]);
    expect(words(diffInline('Začátek', '<b>Za</b>čátek'))).toEqual([['format', 'Začátek']]);
    const link = (href: string) => `viz <a href="${href}">atlas</a>`;
    expect(words(diffInline(link('https://a.cz'), link('https://b.cz')))).toEqual([
      ['same', 'viz'],
      ['link', 'atlas'],
    ]);
    const diff = diffInline(area('m', 't', 'a1', 'kost'), area('m', 't', 'a2', 'kost'));
    expect(diff.segments[0]).toMatchObject({ kind: 'link', newer: [{ link: 'area:m/t/a2' }] });
    expect(diff.wordsAdded + diff.wordsRemoved).toBe(0);
  });

  it('a short word between two changes joins them', () => {
    expect(words(diffInline('dlouhý a tenký', 'krátký a silný'))).toEqual([
      ['removed', 'dlouhý a tenký'],
      ['added', 'krátký a silný'],
    ]);
  });

  it('says rewritten below half of the words shared', () => {
    expect(diffInline('jeden dva tři čtyři', 'jeden pět šest sedm').rewritten).toBe(true);
    expect(diffInline('jeden dva tři čtyři', 'jeden dva pět šest').rewritten).toBe(false);
    expect(diffInline('', 'nový text').rewritten).toBe(false);
  });

  it('above the cap of cells removes all and adds all, apart from common ends', () => {
    const side = (prefix: string) => Array.from({ length: 1100 }, (_, i) => `${prefix}${i}`).join(' ');
    expect(1100 * 1100).toBeGreaterThan(MAX_CELLS);
    const diff = diffInline(`úvod ${side('a')} konec`, `úvod ${side('b')} konec`);
    expect(diff.segments.map((s) => s.kind)).toEqual(['same', 'removed', 'added', 'same']);
  });
});
