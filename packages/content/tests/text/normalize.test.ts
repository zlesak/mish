import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { doc, h, p } from '../../src/test/docs.js';
import { buildOutline } from '../../src/outline/index.js';
import { chapterParts, normalizeSearchText, normalizeWithMap, originalRange } from '../../src/text/index.js';

// PV-11 (#53, SRC-022/023): the normalized text of a part keeps a map back to the original, so a highlight found in the
// normalized text (no diacritics, lower case, single spaces) points at the same letters of the original text.

/** What pasted texts carry unseen: zero-width, direction and joining characters, soft hyphen, BOM. */
const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/** The normalization before PV-11, on the whole string (the reference: the index and the queries were built with it). */
const reference = (text: string) =>
  text
    .replace(INVISIBLE, '')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();

/** Text with what moves offsets: precomposed and decomposed diacritics, ligatures, runs of white space, astral chars. */
const tricky = fc
  .array(
    fc.oneof(
      fc.constantFrom(
        'č',
        'ů',
        'Ž',
        'c\u030C',
        'u\u030A',
        'Z\u030C',
        'e\u0301\u0301',
        '\u030C',
        'ﬁ',
        'ﬀ',
        'Æ',
        'İ',
        'ẞ',
        '한',
        '😀',
        ' ',
        '  ',
        '\n\t',
        '\u00A0',
        '\u2003',
        '\u00AD',
        '\u200B',
        '\u200D',
        '\uFEFF',
        '\u200E',
        '\u202B',
        '\u2064',
        '\u2068',
        '\u034F',
      ),
      fc.string({ unit: 'grapheme', maxLength: 4 }),
      fc.string({ unit: 'binary', maxLength: 3 }),
    ),
    { maxLength: 40 },
  )
  .map((pieces) => pieces.join(''));

describe('normalizeWithMap (PV-11, SRC-023)', () => {
  it('its text is the search normalization of the whole string (outside a final sigma)', () => {
    fc.assert(
      fc.property(tricky, (text) => {
        fc.pre(!/Σ/u.test(text));
        expect(normalizeWithMap(text).text).toBe(reference(text));
        expect(normalizeSearchText(text)).toBe(reference(text));
      }),
      { numRuns: 2000 },
    );
  });

  it('every word of the normalized text maps to original letters that normalize to that word', () => {
    fc.assert(
      fc.property(tricky, (text) => {
        const { text: norm, map } = normalizeWithMap(text);
        let at = 0;
        for (const word of norm.split(' ')) {
          if (word !== '') {
            const range = originalRange(map, norm.length, at, at + word.length);
            expect(range.start).toBeLessThan(range.end);
            expect(normalizeSearchText(text.slice(range.start, range.end))).toBe(word);
            // and never splits a letter from its marks: no combining mark is left right after the range
            expect(text.slice(range.end)).not.toMatch(/^\p{M}/u);
          }
          at += word.length + 1;
        }
      }),
      { numRuns: 2000 },
    );
  });

  it('any range of letters maps to a range that covers them: start of the first, end of the last with its marks', () => {
    fc.assert(
      fc.property(tricky, fc.nat(), fc.nat(), (text, a, b) => {
        const { text: norm, map } = normalizeWithMap(text);
        fc.pre(norm.length > 0);
        const s = a % norm.length;
        const e = s + 1 + (b % (norm.length - s));
        const range = originalRange(map, norm.length, s, e);
        expect(range.start).toBeGreaterThanOrEqual(0);
        expect(range.end).toBeLessThanOrEqual(text.length);
        expect(range.start).toBeLessThan(range.end);
        // Each normalized letter comes from inside the range: folding the range contains the normalized slice.
        expect(normalizeSearchText(text.slice(range.start, range.end))).toContain(norm.slice(s, e).trim());
      }),
      { numRuns: 2000 },
    );
  });

  it('"Mozeček" behind decomposed diacritics and a run of spaces: the offsets point at "M" and after "k"', () => {
    const original = 'Žlu\u030Ctoučky\u0301   kůn\u030C a Moze\u030Cček';
    const { text, map } = normalizeWithMap(original);
    expect(text).toBe('zlutoucky kun a mozecek');
    const at = text.indexOf('mozecek');
    const range = originalRange(map, text.length, at, at + 'mozecek'.length);
    expect(original.slice(range.start, range.end)).toBe('Moze\u030Cček');
    // a decomposed letter keeps its mark: "č" of "kůn\u030C" is not split from its caron
    const kun = text.indexOf('kun');
    expect(original.slice(...Object.values(originalRange(map, text.length, kun, kun + 3)))).toBe('kůn\u030C');
  });

  it('a decomposed letter at the very end keeps its mark (the end of the last word)', () => {
    const original = 'na konci kůn\u030C  ';
    const { text, map } = normalizeWithMap(original);
    const at = text.indexOf('kun');
    const range = originalRange(map, text.length, at, at + 3);
    expect(original.slice(range.start, range.end)).toBe('kůn\u030C');
  });

  it('the map is compact: one breakpoint per shift, none for plain Czech text', () => {
    const plain = 'Mozeček řídí koordinaci pohybů a udržuje rovnováhu těla.';
    expect(normalizeWithMap(plain).map).toEqual([0, 0, plain.length, plain.length]);
    const shifted = normalizeWithMap('  a   b');
    expect(shifted.text).toBe('a b');
    expect(shifted.map).toEqual([0, 2, 2, 6, 3, 7]);
  });

  it('invisible characters of pasted text are dropped, and a highlight still covers the letters (#733)', () => {
    for (const c of ['\u00AD', '\u200B', '\u200C', '\u200D', '\u2060', '\uFEFF']) {
      expect(normalizeSearchText(`${c}Srde${c}č${c}ní ${c} komora${c}`), `U+${c.charCodeAt(0).toString(16)}`).toBe(
        'srdecni komora',
      );
      expect(normalizeSearchText(c)).toBe('');
    }
    const original = 'a Srde\u00ADč\u200Bní b';
    const { text, map } = normalizeWithMap(original);
    const at = text.indexOf('srdecni');
    const range = originalRange(map, text.length, at, at + 'srdecni'.length);
    expect(original.slice(range.start, range.end)).toBe('Srde\u00ADč\u200Bní');
  });

  it('direction marks, embeddings, isolates and invisible operators leave no trace either', () => {
    const codes = [0x034f, 0x200e, 0x200f, 0x202a, 0x202e, 0x2060, 0x2064, 0x2066, 0x2069];
    for (const c of codes.map((code) => String.fromCodePoint(code))) {
      expect(normalizeSearchText(`${c}Srde${c}č${c}ní ${c} komora${c}`), `U+${c.charCodeAt(0).toString(16)}`).toBe(
        'srdecni komora',
      );
      expect(normalizeSearchText(c)).toBe('');
    }
  });

  it('a highlight next to such characters stays on its letters, also among characters outside the BMP', () => {
    const original = '😀\u200E 𝔸\u2067 \u202BSrde\u200Fční\u202C 😀';
    const { text, map } = normalizeWithMap(original);
    expect(text).toBe('😀 𝔸 srdecni 😀');
    const at = text.indexOf('srdecni');
    const range = originalRange(map, text.length, at, at + 'srdecni'.length);
    // The mark before the word stays out; the one right after it goes with the last letter and is not seen.
    expect(original.slice(range.start, range.end)).toBe('Srde\u200Fční\u202C');
    const astral = text.indexOf('𝔸');
    const letter = originalRange(map, text.length, astral, astral + '𝔸'.length);
    expect(original.slice(letter.start, letter.end)).toBe('𝔸\u2067');
  });

  it('a blank text is empty and maps nothing', () => {
    expect(normalizeWithMap('  \n ')).toEqual({ text: '', map: [0, 0] });
    expect(normalizeWithMap('')).toEqual({ text: '', map: [0, 0] });
  });
});

describe('chapterParts (PV-11, SRC-022): the text of a chapter per subchapter', () => {
  const content = doc(
    p('intro', 'Úvod <b>kapitoly</b>'),
    h('h1', 1, 'Mozek'),
    p('p1', 'Mozeček řídí pohyb.'),
    h('h1b', 2, 'Detail'),
    p('p2', 'Další text'),
    h('h2', 1, 'Mícha'),
    h('h3', 1, 'Prázdná <i>část</i>'),
  );

  it('one part per level-1 header (its id), the blocks before the first one as the part with no subchapter', () => {
    expect(chapterParts(content)).toEqual([
      { subchapterId: null, original: 'Úvod kapitoly' },
      { subchapterId: 'h1', original: 'Mozek Mozeček řídí pohyb. Detail Další text' },
      { subchapterId: 'h2', original: 'Mícha' },
      { subchapterId: 'h3', original: 'Prázdná část' },
    ]);
  });

  it('the subchapter ids are those of the outline the reader shows (buildOutline)', () => {
    const ids = chapterParts(content)
      .map((part) => part.subchapterId)
      .filter((id) => id !== null);
    expect(ids).toEqual(buildOutline(content).subchapters.map((s) => s.id));
  });

  it('every part normalized and joined is the indexed text of the content', () => {
    const joined = chapterParts(content)
      .map((part) => part.original)
      .join(' ');
    expect(normalizeSearchText(joined)).toBe(
      'uvod kapitoly mozek mozecek ridi pohyb. detail dalsi text micha prazdna cast',
    );
  });

  it('a byte order mark inside a word does not split it: the part matches as the indexed text does (#733)', () => {
    const marked = doc(p('p', 'Srde\uFEFFční komora'));
    expect(normalizeSearchText(chapterParts(marked)[0]!.original)).toBe('srdecni komora');
  });

  it('a part without text is left out; malformed documents give no parts and never throw', () => {
    expect(chapterParts(doc(h('a', 1, 'Jen nadpis'), h('b', 1, '   ')))).toEqual([
      { subchapterId: 'a', original: 'Jen nadpis' },
    ]);
    for (const input of [null, 'x', 1, {}, { blocks: 'x' }, { blocks: [null, { type: 'header' }] }])
      expect(chapterParts(input)).toEqual([]);
  });

  it('a level-1 header with an id outside the subchapter id pattern does not start a part (its text stays)', () => {
    const odd = { blocks: [h('ok', 1, 'Prvni'), { id: 'bad id!', type: 'header', data: { text: 'Druhy', level: 1 } }] };
    expect(chapterParts(odd)).toEqual([{ subchapterId: 'ok', original: 'Prvni Druhy' }]);
  });
});
