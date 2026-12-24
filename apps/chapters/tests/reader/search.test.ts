import { describe, expect, it } from 'vitest';
import { findMatches, searchQuery } from '../../src/reader/search';

const texts = (pieces: string[], query: string) =>
  findMatches(pieces, query).map(({ start, end }) =>
    start.piece === end.piece
      ? pieces[start.piece]!.slice(start.offset, end.offset)
      : pieces[start.piece]!.slice(start.offset) +
        pieces.slice(start.piece + 1, end.piece).join('') +
        pieces[end.piece]!.slice(0, end.offset),
  );

describe('search in a chapter: case and diacritics do not matter (#48)', () => {
  it('"chocholik" finds "chocholík" and "Chocholík", each once', () => {
    expect(texts(['Velký chocholík a malý Chocholík.'], 'chocholik')).toEqual(['chocholík', 'Chocholík']);
  });

  it('a query with diacritics finds the text without them, too', () => {
    expect(texts(['trochanter CHOCHOLIK'], 'Chocholík')).toEqual(['CHOCHOLIK']);
  });

  it('a match may span inline formatting (several text pieces)', () => {
    expect(texts(['velký cho', 'cho', 'lík!'], 'chocholik')).toEqual(['chocholík']);
  });

  it('white space runs equal one space, as in the query', () => {
    expect(texts(['velký \n  chocholík'], 'velky  chocholik')).toEqual(['velký \n  chocholík']);
  });

  it('invisible characters of pasted text do not count, in the text or in the query (#733)', () => {
    expect(texts(['velký chocho\u00ADlík a chocho', '\u200Blík'], 'choc\u200Bholik')).toEqual([
      'chocho\u00ADlík',
      'chocho\u200Blík',
    ]);
    expect(texts(['a\uFEFFb'], 'ab')).toEqual(['a\uFEFFb']);
  });

  it('positions point into the original text even after characters that fold to nothing', () => {
    const [match] = findMatches(['ěščřžýáíé kost'], 'kost');
    expect(match).toEqual({ start: { piece: 0, offset: 10 }, end: { piece: 0, offset: 14 } });
  });

  it('occurrences do not overlap; a blank query finds nothing', () => {
    expect(texts(['aaaa'], 'aa')).toHaveLength(2);
    expect(findMatches(['text'], '   ')).toEqual([]);
    expect(searchQuery('  Kost  ')).toBe('kost');
  });
});
