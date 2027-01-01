// The search of the guides (#1060, DOC-009): words anywhere in a guide, titles before headings before texts.
import { describe, expect, it } from 'vitest';
import type { DocsEntry, DocsGuide } from '../../src/docs/guide';
import { guideSections, queryWords, searchGuides } from '../../src/docs/search';

const entry = (id: string, title: string, summary = ''): DocsEntry => ({
  id,
  title,
  area: 'chapter',
  roles: [],
  summary,
  status: 'ready',
});
const paragraph = (id: string, text: string) => ({ id, type: 'paragraph' as const, data: { text } });
const header = (id: string, text: string) => ({ id, type: 'header' as const, data: { text, level: 2 as const } });
const filler = 'Dlouhý úvodní text o ničem zvláštním, který jen zabírá místo před hledaným slovem. ';
const blocks: DocsGuide['blocks'] = [
  paragraph('p', `${filler}Na kurz se zapíšete <b>kódem</b> od vyučujícího. ${filler}${filler}`),
  header('h', 'Spolupracovníci'),
  {
    id: 'l',
    type: 'list',
    data: { style: 'ordered', items: [{ content: 'Na kapitole pracujte <i>společně</i>.', items: [] }] },
  },
  { id: 'i', type: 'image', data: { file: { url: '/x.webp' }, alt: 'skrytý popis', caption: 'Panel sdílení' } },
];
const guide = entry('edit', 'Upravit kapitolu', 'Úpravy a historie verzí');
const texts = new Map([['edit', guideSections(blocks)]]);
const search = (query: string, entries = [guide]) => searchGuides(entries, texts, queryWords(query));

describe('search of the guides', () => {
  it('finds words of the text without regard to case and diacritics, with the piece of text around them', () => {
    const [found] = search('KODEM vyucujiciho');
    expect(found).toMatchObject({ rank: 2, sectionId: null, heading: '' });
    expect(found!.snippet).toContain('zapíšete kódem od vyučujícího');
    expect(found!.snippet.startsWith('… ')).toBe(true);
    expect(found!.snippet.endsWith(' …')).toBe(true);
    expect(found!.snippet.length).toBeLessThan(180);
  });

  it('gives the section under its heading, for a word of the heading or of its text', () => {
    expect(search('spolupracovnic')[0]).toMatchObject({ rank: 1, sectionId: 'h', heading: 'Spolupracovníci' });
    expect(search('spolecne')[0]).toMatchObject({
      rank: 2,
      sectionId: 'h',
      snippet: expect.stringMatching(/společně/),
    });
    expect(search('panel sdileni')[0]).toMatchObject({ sectionId: 'h' });
  });

  it('a title hit leads to the top of the guide', () => {
    expect(search('upravit kapitolu')[0]).toMatchObject({ rank: 0, sectionId: null, snippet: '' });
  });

  it('needs every word, and compares it as the words of a title (DOC-009)', () => {
    expect(search('jednorožec')).toEqual([]);
    expect(search('skrytý')).toEqual([]);
    expect(search('kapitola')).toHaveLength(1);
    expect(search('vyučujícím kódu')).toHaveLength(1);
    expect(search('kódovací')).toEqual([]);
    expect(search('spo\u00ADlečně\u200B')).toHaveLength(1);
    expect(queryWords('  ')).toEqual([]);
  });

  it('a long word may differ at its end, a short one not; a closer form comes first', () => {
    expect(search('spolupráce')[0]).toMatchObject({ loose: 1, sectionId: 'h' });
    expect(search('vyučujícímu')[0]!.snippet).toContain('od vyučujícího');
    expect(search('kapitán')).toEqual([]);
    const exact = entry('x', 'Spolupráce');
    expect(search('spolupráce', [guide, exact]).map((hit) => hit.entry.id)).toEqual(['x', 'edit']);
  });

  it('does not let common words decide, unless there is nothing else', () => {
    expect(queryWords('jak se zapsat do skupiny?')).toEqual(['zapsat', 'skupiny']);
    expect(queryWords('jak na')).toEqual(['jak', 'na']);
  });

  it('takes each word once, and only so many of a pasted page', () => {
    expect(queryWords('kód KÓD kód, skupiny')).toEqual(['kod', 'skupiny']);
    const page = Array.from({ length: 5000 }, (_, i) => `slovo${i}`).join(' ');
    expect(queryWords(page)).toHaveLength(10);
    expect(queryWords('x'.repeat(100_000))[0]).toHaveLength(200);
  });

  it('when no guide has every word, gives the ones with most of them', () => {
    const other = entry('o', 'Historie');
    const hits = search('historie kód jednorožec', [other, guide]);
    expect(hits.map((hit) => [hit.entry.id, hit.found])).toEqual([['edit', 2]]);
  });

  it('puts the piece of text around another form of the word', () => {
    expect(search('vyučujícím')[0]!.snippet).toContain('od vyučujícího');
  });

  it('puts titles before headings before texts, otherwise keeps the order', () => {
    const plain = entry('a', 'Jiný návod', 'zmínka: spolupracovníci');
    const titled = entry('b', 'Spolupracovníci');
    expect(search('spolupracovníci', [plain, guide, titled]).map((hit) => hit.entry.id)).toEqual(['b', 'edit', 'a']);
  });
});
