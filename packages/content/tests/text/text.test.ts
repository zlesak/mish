import { describe, expect, it } from 'vitest';
import legacy from '../../src/test/fixtures/legacy-chapter.json' with { type: 'json' };
import { doc, h, img, p, table } from '../../src/test/docs.js';
import { extractText, matchesSearch, normalizeSearchText, searchWords } from '../../src/text/index.js';

describe('extractText (#74, SRC-008)', () => {
  it('a chapter of the old system gives only its text: no JSON keys, no tags', () => {
    const text = extractText(legacy);
    for (const leak of ['paragraph', 'blocks', 'data', '<b>', '</b>', 'withheadings', 'base64', 'cdx-']) {
      expect(text).not.toContain(leak);
    }
    // Text from paragraphs, list items, table cells and the header is there, normalized.
    expect(text).toContain('povinne zadejte nazev modelu v systemu');
    expect(text).toContain('barva (v hexadecimalnim tvaru');
    expect(text).toContain('otevrete administracni centrum');
  });

  it('the query "explorativni" finds "Explorativní"', () => {
    const text = extractText(doc(h('a', 1, 'Explorativní test kapitola'), p('b', 'Obsah')));
    expect(matchesSearch(text, 'explorativni')).toBe(true);
    expect(matchesSearch(text, 'EXPLORATIVNÍ test')).toBe(true);
  });

  it('reads every block type, tables with their caption, images by alt and caption', () => {
    const text = extractText(
      doc(
        p('p', '<i>odstavec</i>'),
        table('t'),
        img('i', 'Lebka zepředu', 'Obr. 1'),
        { id: 'q', type: 'quote', data: { text: 'citát', caption: 'autor' } },
        { id: 'c', type: 'code', data: { code: 'kód()' } },
        {
          id: 'l',
          type: 'list',
          data: { style: 'unordered', items: [{ content: 'a', items: [{ content: 'vnořená', items: [] }] }] },
        },
        { id: 'u', type: 'unconverted', data: { origin: 'moodle', text: 'nepřevedeno' } },
      ),
    );
    expect(text).toBe(
      'odstavec barva oblast #ff0000 kost oblasti lebka zepredu obr. 1 citat autor kod() a vnorena neprevedeno',
    );
  });

  it('never throws on malformed documents', () => {
    for (const input of [
      null,
      'x',
      1,
      {},
      { blocks: 'x' },
      { blocks: [null, 1, { type: 'paragraph' }, { type: 'x', data: {} }] },
    ]) {
      expect(extractText(input)).toBe('');
    }
    expect(extractText({ blocks: [{ type: 'list', data: { items: ['old <b>string</b> item'] } }] })).toBe(
      'old string item',
    );
  });
});

describe('search words (SRC-001, SRC-003)', () => {
  it('every word must match; an empty query matches nothing', () => {
    const text = normalizeSearchText('Kapitola o mozku a míše');
    expect(matchesSearch(text, 'Kapitola o mozku')).toBe(true);
    expect(matchesSearch(text, 'kapitola srdce')).toBe(false);
    expect(matchesSearch(text, '   ')).toBe(false);
    expect(searchWords('  C++ (základy) ')).toEqual(['c++', '(zaklady)']);
  });
});
