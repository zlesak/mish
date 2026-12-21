import { describe, expect, it } from 'vitest';
import { chapterParts, normalizeSearchText, searchWords } from '@mish/content';
import {
  boundedEntry,
  ENTRY_BUDGET,
  indexParts,
  liveEntry,
  SEGMENT_LENGTH,
  type SearchEntryDocument,
  type SearchPart,
} from '../../../src/modules/search/search-entry';
import {
  MAX_HIGHLIGHTS,
  MAX_SNIPPETS,
  SNIPPET_LENGTH,
  snippetsOf,
  type SearchSnippet,
} from '../../../src/modules/search/snippets';

// PV-11 (#53): snippets of one chapter from its indexed parts, pure (SRC-022, SRC-023). Access is not decided here:
// the controller asks for snippets only of chapters that passed the access filter (SRC-024, search.test.ts).

const para = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const head = (id: string, text: string, level = 1) => ({ id, type: 'header', data: { text, level } });
const parts = (...blocks: unknown[]): SearchPart[] => indexParts({ blocks });
const snip = (q: string, ...blocks: unknown[]) => snippetsOf(parts(...blocks), searchWords(q));
/** The highlighted pieces of a snippet, as the UI cuts them. */
const marked = (s: SearchSnippet) => s.highlights.map((h) => s.text.slice(h.start, h.start + h.length));

const filler = (n: number, word = 'slovo') => Array.from({ length: n }, (_, i) => `${word}${i}`).join(' ');

describe('snippetsOf (SRC-022, SRC-023)', () => {
  it('SRC-022 example: "mozeček" in the subchapters h2 and h5 → two snippets with their subchapter ids', () => {
    const snippets = snip(
      'mozeček',
      para('i', 'Úvod bez hledaného slova.'),
      head('h1', 'Hlava'),
      para('a', 'Lebka chrání mozek.'),
      head('h2', 'Mozková kůra'),
      para('b', 'Mozeček řídí koordinaci pohybů.'),
      head('h3', 'Kmen'),
      head('h4', 'Mícha'),
      head('h5', 'Shrnutí'),
      para('c', 'Poškození, které zasáhne mozeček, se projeví poruchou rovnováhy.'),
    );
    expect(snippets.map((s) => s.subchapterId)).toEqual(['h2', 'h5']);
    expect(snippets[0]).toEqual({
      subchapterId: 'h2',
      text: 'Mozková kůra Mozeček řídí koordinaci pohybů.',
      highlights: [{ start: 13, length: 7 }],
    });
    expect(marked(snippets[1]!)).toEqual(['mozeček']);
  });

  it('text before the first subchapter has subchapterId null; at most 3 snippets, in document order', () => {
    const snippets = snip(
      'kost',
      para('i', 'Kost v úvodu.'),
      ...['a', 'b', 'c', 'd'].flatMap((id) => [head(id, `Část ${id}`), para(`p${id}`, `Další kost ${id}.`)]),
    );
    expect(snippets).toHaveLength(MAX_SNIPPETS);
    expect(snippets.map((s) => s.subchapterId)).toEqual([null, 'a', 'b']);
  });

  it('no snippets when the words are only in the name (the name is not a part)', () => {
    expect(snip('lebka', head('h', 'Úvod'), para('p', 'Text o kostech.'))).toEqual([]);
    expect(snip('', para('p', 'Cokoli'))).toEqual([]);
  });

  it('SRC-023: highlights point at the original letters through decomposed diacritics and runs of spaces', () => {
    // Decomposed carons and acutes (as pasted from some editors) shift every offset after them by one unit.
    const original =
      'Z\u030Clutoucky\u0301 ku\u030An\u030C a\u00A0\u00A0 take\u0301 mozec\u030Cek r\u030Ci\u0301di\u0301.';
    const [snippet] = snip('mozecek ridi', para('p', original));
    expect(snippet!.text).toBe(original.replace(/\u00A0\u00A0 /u, ' '));
    expect(marked(snippet!)).toEqual(['mozec\u030Cek', 'r\u030Ci\u0301di\u0301']);
    for (const piece of marked(snippet!)) expect(['mozecek', 'ridi']).toContain(normalizeSearchText(piece));
  });

  it('a window of at most 160 characters around the first occurrence, cut at word boundaries, marked "…"', () => {
    const text = `${filler(40, 'pred')} Mozeček řídí pohyb. ${filler(40, 'po')}`;
    const [snippet] = snip('mozecek', para('p', text));
    expect(snippet!.text.length).toBeLessThanOrEqual(SNIPPET_LENGTH);
    expect(snippet!.text.startsWith('…')).toBe(true);
    expect(snippet!.text.endsWith('…')).toBe(true);
    // whole words only: every word of the snippet is a word of the text
    const words = new Set(text.split(' '));
    for (const word of snippet!.text.slice(1, -1).split(' ')) expect(words, word).toContain(word);
    expect(marked(snippet!)).toEqual(['Mozeček']);
    // the occurrence is in the first half, with context after it
    expect(snippet!.highlights[0]!.start).toBeLessThan(SNIPPET_LENGTH / 2);
  });

  it('a short part is the whole snippet, without "…"', () => {
    const [snippet] = snip('kost', para('p', 'Kost je tvrdá.'));
    expect(snippet).toEqual({ subchapterId: null, text: 'Kost je tvrdá.', highlights: [{ start: 0, length: 4 }] });
  });

  it('every occurrence of every word inside the window, sorted and without overlap (overlaps merged)', () => {
    const [snippet] = snip('kost ostni kostni', para('p', 'Kostní dřeň: kost a ostní výběžky, kost.'));
    const hs = snippet!.highlights;
    for (let i = 1; i < hs.length; i++)
      expect(hs[i]!.start).toBeGreaterThanOrEqual(hs[i - 1]!.start + hs[i - 1]!.length);
    expect(marked(snippet!)).toEqual(['Kostní', 'kost', 'ostní', 'kost']);
  });

  it('an occurrence longer than the window is cut to it; at most 20 highlights', () => {
    const long = 'a'.repeat(400);
    const [cut] = snip(long, para('p', `x ${long} y`));
    expect(cut!.text.length).toBeLessThanOrEqual(SNIPPET_LENGTH);
    expect(cut!.highlights).toHaveLength(1);
    expect(cut!.highlights[0]!.start + cut!.highlights[0]!.length).toBeLessThanOrEqual(cut!.text.length);
    const [many] = snip('a', para('p', Array.from({ length: 60 }, () => 'a').join(' ')));
    expect(many!.highlights).toHaveLength(MAX_HIGHLIGHTS);
  });

  it('the snippet text is plain text from the blocks: no tags, entities stay literal characters', () => {
    const [snippet] = snip('vzorec', para('p', '<b>Vzorec</b> a &lt;script&gt; &amp; 1 &lt; 2'));
    expect(snippet!.text).toBe('Vzorec a <script> & 1 < 2');
    expect(marked(snippet!)).toEqual(['Vzorec']);
  });

  it('entries indexed before PV-11 (no parts) give no snippets', () => {
    expect(snippetsOf(undefined, ['kost'])).toEqual([]);
  });

  it('indexParts keeps the outline split of chapterParts', () => {
    const content = { blocks: [para('i', 'Úvod'), head('h', 'Mozek'), para('p', 'Text')] };
    expect(indexParts(content).map((p) => [p.subchapterId, p.original])).toEqual(
      chapterParts(content).map((p) => [p.subchapterId, p.original]),
    );
  });

  it('NIT-1: the window never starts on the second half of a surrogate pair (a run of emoji before the word)', () => {
    // 'x' + 200 emoji puts every low surrogate on an even offset; the occurrence at 402 puts the window start on 352.
    const text = `x${'😀'.repeat(200)}amozecek ${filler(30)}`;
    const [snippet] = snip('mozecek', para('p', text));
    expect(snippet!.text).not.toMatch(/\p{Cs}/u);
    expect(marked(snippet!)).toEqual(['mozecek']);
  });
});

describe('round 2 (DEVCR MAJOR-1, MINOR-3): parts are stored as bounded segments, no offset map', () => {
  const long = (words: number, prefix: string) => filler(words, prefix);

  it('a long part is cut into segments of at most SEGMENT_LENGTH at spaces; the segments join back to the part', () => {
    const text = long(1200, 'slovo'); // ~10 000 characters
    const segments = parts(head('h', 'Dlouhá'), para('p', text));
    expect(segments.length).toBeGreaterThan(4);
    for (const segment of segments) {
      expect(segment.subchapterId).toBe('h');
      expect(segment.original.length).toBeLessThanOrEqual(SEGMENT_LENGTH);
      expect(segment.text).toBe(normalizeSearchText(segment.original));
      expect(Object.keys(segment)).not.toContain('map');
    }
    expect(segments.map((s) => s.original).join(' ')).toBe(`Dlouhá ${text}`);
    expect(segments[0]!.lead).toBeUndefined();
    expect(segments[0]!.trail).toBe(true);
    expect(segments.at(-1)!.lead).toBe(true);
    expect(segments.at(-1)!.trail).toBeUndefined();
  });

  it('a word deep in a long part is found in its segment; the cut ends of a segment are marked "…"', () => {
    const text = `${long(1000, 'pred')} Mozeček ${long(1000, 'po')}`;
    const [snippet] = snip('mozecek', para('p', text));
    expect(marked(snippet!)).toEqual(['Mozeček']);
    expect(snippet!.text.startsWith('…')).toBe(true);
    expect(snippet!.text.endsWith('…')).toBe(true);
    // one snippet per subchapter even when several of its segments match
    const many = snip('slovo', head('h', 'A'), para('p', long(2000, 'slovo')), head('i', 'B'), para('q', 'slovo'));
    expect(many.map((s) => s.subchapterId)).toEqual(['h', 'i']);
  });

  it('a segment that continues a part, or is continued, is marked "…" at that end even with the word at its edge', () => {
    const segment = (lead: boolean, trail: boolean): SearchPart => ({
      subchapterId: null,
      original: 'Mozeček',
      text: 'mozecek',
      ...(lead ? { lead: true as const } : {}),
      ...(trail ? { trail: true as const } : {}),
    });
    const text = (lead: boolean, trail: boolean) => snippetsOf([segment(lead, trail)], ['mozecek'])[0]!.text;
    expect([text(false, false), text(true, false), text(false, true), text(true, true)]).toEqual([
      'Mozeček',
      '…Mozeček',
      'Mozeček…',
      '…Mozeček…',
    ]);
  });

  it('NIT-A: an emoji word longer than a segment, with the hard cut falling inside a pair, keeps every pair whole', () => {
    // 'x' shifts the pairs: unit SEGMENT_LENGTH - 1 is a high surrogate, so a plain cut at SEGMENT_LENGTH would split it
    const word = `x${'😀'.repeat(SEGMENT_LENGTH)}`;
    expect(word.charCodeAt(SEGMENT_LENGTH - 1)).toBe(0xd83d);
    const segments = parts(para('p', word));
    expect(segments.length).toBeGreaterThan(1);
    for (const segment of segments) {
      expect(segment.original.length).toBeLessThanOrEqual(SEGMENT_LENGTH);
      expect(segment.original).not.toMatch(/\p{Cs}/u);
    }
    expect(segments[0]!.original.length).toBe(SEGMENT_LENGTH - 1);
    expect(segments.map((s) => s.original).join('')).toBe(word);
  });

  it('a word longer than a segment is cut hard, never inside a surrogate pair', () => {
    const segments = parts(para('p', '😀'.repeat(SEGMENT_LENGTH)));
    for (const segment of segments) expect(segment.original).not.toMatch(/\p{Cs}/u);
    expect(segments.map((s) => s.original).join('')).toBe('😀'.repeat(SEGMENT_LENGTH));
  });

  it('boundedEntry: over the budget the parts go (no snippets, still searchable); over it still, the text goes too', () => {
    const entry = liveEntry(
      { id: 'c', name: 'N', state: 'draft', version: 1, content: { blocks: [para('p', long(300, 'slovo'))] } as never },
      new Date(0),
    );
    expect(entry.parts!.length).toBeGreaterThan(0);
    expect(boundedEntry(entry, ENTRY_BUDGET)).toBe(entry);
    const withoutParts = boundedEntry(entry, 3000);
    expect(withoutParts).toMatchObject({ parts: [], partsOmitted: true, text: entry.text });
    const bare: SearchEntryDocument = boundedEntry(entry, 200);
    expect(bare).toMatchObject({ parts: [], partsOmitted: true, text: '' });
  });
});
