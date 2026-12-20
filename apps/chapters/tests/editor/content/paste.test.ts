// @vitest-environment jsdom
// CH-034: content pasted from Word, Google Docs and a web page ends up as the format's own blocks and marks. The corpus
// in fixtures/paste/ is synthetic (invented text, the markup shapes those programs write); each sample goes through the
// editor's real paste path (`transformPastedHTML`, then ProseMirror's parser, then `fromEditorHtml`).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Editor } from '@tiptap/core';
import { describe, expect, it, vi } from 'vitest';
import { parseInline, type ChapterContent, type ContentBlock } from '@mish/content';
import { fromEditorHtml } from '../../../src/editor/content/convert';
import { createChapterEditor } from '../../../src/editor/content/createEditor';
import { cleanPastedHtml, isPictureOnlyHtml, MAX_PASTE_DEPTH } from '../../../src/editor/content/paste';
import { checkEditor } from '../../../src/editor/findings';

const sample = (name: string) =>
  readFileSync(path.join(import.meta.dirname, 'fixtures', 'paste', `${name}.html`), 'utf8');

// jsdom has no ClipboardEvent, which ProseMirror's `pasteHTML` creates.
(globalThis as { ClipboardEvent?: unknown }).ClipboardEvent ??= class extends Event {
  clipboardData = null;
};

/** Pastes `html` into an empty editor the way the browser does and returns the saved blocks. */
function paste(html: string): { blocks: ContentBlock[]; dropped: number } {
  let dropped = 0;
  const editor: Editor = createChapterEditor({
    element: document.body.appendChild(document.createElement('div')),
    content: { blocks: [{ id: 'p0', type: 'paragraph', data: { text: '' } }] },
    label: 'Obsah',
    captionLabels: { table: 'Popisek tabulky', quote: 'Autor' },
    onAreaLinkRequest: () => undefined,
    onImagesDropped: (count) => (dropped += count),
  });
  editor.view.pasteHTML(html);
  const blocks = fromEditorHtml(editor.getHTML()).blocks;
  editor.destroy();
  return { blocks, dropped };
}

const text = (block: ContentBlock | undefined): string =>
  block && 'text' in block.data ? String(block.data.text) : '';
/** The blocks as `type:text` lines, to compare a whole paste in one assertion. */
const outline = (blocks: ContentBlock[]) =>
  blocks.map((b) => {
    if (b.type === 'list') return `list(${b.data.style}):${JSON.stringify(b.data.items)}`;
    if (b.type === 'table') return `table:${JSON.stringify(b.data.content)}`;
    if (b.type === 'image') return `image:${JSON.stringify(b.data.file)}`;
    return `${b.type}${b.type === 'header' ? b.data.level : ''}:${text(b)}`;
  });

describe('CH-034: Word', () => {
  const { blocks, dropped } = paste(sample('word-document'));

  it('one paragraph per paragraph: nested spans, mso styles, o:p and empty paragraphs are gone', () => {
    expect(blocks.map((b) => b.type)).toEqual(['header', 'paragraph', 'paragraph', 'table']);
    expect(text(blocks[0])).toBe('Stehenní kost');
    // the source's line break is a space, `&nbsp;` runs are one space, bold and italic are kept as tags
    expect(text(blocks[1])).toBe('Hlavice je <b>kulovitá</b> a směřuje <i>mediálně</i>.');
    expect(JSON.stringify(blocks)).not.toMatch(/mso|<span|<o:p|MsoNormal|style=/);
  });

  it("keeps a real link, drops a bookmark anchor and a picture that is a file on the teacher's disk", () => {
    expect(text(blocks[2])).toBe('Viz <a href="https://example.org/atlas?a=1&amp;b=2">atlas</a> a kapitolu.');
    expect(blocks.some((b) => b.type === 'image')).toBe(false);
    expect(dropped).toBe(1);
  });

  it('a table keeps its cells and its heading row', () => {
    const table = blocks[3]!;
    expect(table.type === 'table' && table.data.content).toEqual([
      ['<b>Část</b>', '<b>Význam</b>'],
      ['Caput', 'hlavice'],
    ]);
  });
});

describe('CH-034: Word lists', () => {
  const { blocks } = paste(sample('word-lists'));

  it('bullet items become one nested bulleted list, numbered items one ordered list', () => {
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'list', 'list']);
    const [, bullets, numbers] = blocks as [ContentBlock, ContentBlock, ContentBlock];
    expect(bullets.type === 'list' && bullets.data.style).toBe('unordered');
    expect(bullets.type === 'list' && bullets.data.items).toEqual([
      { content: 'Pojmenovat hlavici', items: [{ content: 'Krček', items: [] }] },
      { content: 'Najít trochanter', items: [] },
    ]);
    expect(numbers.type === 'list' && numbers.data.style).toBe('ordered');
    expect(numbers.type === 'list' && numbers.data.items.map((i) => i.content)).toEqual([
      'Prohlédnout model',
      'Odpovědět na kvíz',
    ]);
  });

  it('the bullet or number text of the marker is not left in the item', () => {
    expect(JSON.stringify(blocks)).not.toMatch(/[·]|Symbol|Courier|1\.|2\./);
  });
});

describe('CH-034: Google Docs', () => {
  const { blocks, dropped } = paste(sample('google-docs'));

  it('the wrapper that says font-weight:normal does not make the paste bold; real bold, italic and underline stay', () => {
    expect(blocks[0]).toMatchObject({ type: 'header', data: { level: 1, text: 'Pánevní kost' } });
    const paragraph = text(blocks[1]);
    expect(paragraph).toContain('Kyčelní kost je <b>největší</b>');
    expect(paragraph).toMatch(/<(i><u|u><i)> a podtržená kurzíva<\/(u><\/i|i><\/u)>/);
    expect(paragraph).not.toContain('Kyčelní kost je <b>Kyčelní');
    expect(JSON.stringify(blocks)).not.toMatch(/docs-internal|font-weight|white-space|<span|<b><(h1|p)/);
  });

  it("a link goes to the address the author linked, not through Google's tracker", () => {
    expect(text(blocks[1])).toContain('<a href="https://example.org/pelvis">atlas</a>');
    expect(JSON.stringify(blocks)).not.toContain('google.com/url');
  });

  it('lists, tables and the picture from another site (not kept) come out as blocks', () => {
    expect(blocks.map((b) => b.type)).toEqual(['header', 'paragraph', 'list', 'table']);
    const list = blocks[2]!;
    expect(list.type === 'list' && list.data.items.map((i) => i.content)).toEqual(['Kost kyčelní', 'Kost sedací']);
    expect(blocks[3]!.type === 'table' && blocks[3]!.data.content).toEqual([['Ilium', 'kyčelní']]);
    expect(dropped).toBe(1);
  });
});

describe('CH-034: a web page', () => {
  const { blocks, dropped } = paste(sample('web-article'));

  it('wrappers, scripts, forms, buttons and styles vanish; headings deeper than four become level four', () => {
    expect(outline(blocks)).toEqual([
      'header2:Kolenní kloub',
      'paragraph:Kloub spojuje <b>stehenní</b> a holenní kost.',
      'paragraph:Hluboké vnoření <i>beze stylu</i>.',
      'header4:Drobný nadpis',
      expect.stringMatching(/^paragraph:Více v sekci níže/),
      'paragraph:Koleno zepředu',
      expect.stringMatching(/^image:\{"url":"data:image\/png;base64,/),
      'quote:Citát z knihy.',
      'paragraph:Konec<br>řádku',
    ]);
    expect(JSON.stringify(blocks)).not.toMatch(/onclick|steal|<script|track|<button|<input|class=/);
  });

  it('links: a fragment and javascript: lose the link and keep the text; relative, mailto and own addresses stay', () => {
    const links = parseInline(text(blocks[4])).flatMap((n) => (n.kind === 'link' ? [n.href] : []));
    expect(links).toEqual(['/chapters/ch-7', 'mailto:ucitel@example.org']);
    expect(text(blocks[4])).toContain('tomto odkazu');
    expect(text(blocks[4])).not.toContain('javascript');
  });

  it('the picture from another site is not kept and the teacher is told; the data URL picture is kept to be uploaded', () => {
    expect(dropped).toBe(1);
    expect(blocks.filter((b) => b.type === 'image')).toHaveLength(1);
  });
});

describe('CH-034/CH-035: a copy from our own editor is kept as it is', () => {
  const { blocks } = paste(sample('own-copy'));

  it('the area link and the internal link of a chapter copied from another chapter stay', () => {
    expect(blocks[0]).toMatchObject({ type: 'header', data: { level: 1, text: 'Hlavice' } });
    const paragraph = text(blocks[1]);
    expect(paragraph).toContain('data-model-id="femur"');
    expect(paragraph).toContain('<a href="/chapters/ch-9">kapitolu</a>');
  });

  it('Kontrola verifies the pasted area link against the models of this chapter', () => {
    const input = {
      title: 'Kapitola',
      raw: { blocks } as ChapterContent,
      mainModelId: 'femur',
      subchapterModels: {},
      areasReady: true,
      knownTitles: {},
    };
    const codes = (areas: Record<string, Record<string, string[]>>) =>
      checkEditor({ ...input, areas }).findings.map((f) => f.code);
    expect(codes({ femur: { mask: ['a-choch'] } })).not.toContain('AREA_LINK_MISSING');
    expect(codes({})).toContain('AREA_LINK_MISSING');
  });
});

describe('cleanPastedHtml', () => {
  it('leaves plain text alone and never returns markup the editor has no tag for', () => {
    expect(cleanPastedHtml('<p>Ahoj</p>')).toBe('<p>Ahoj</p>');
    const dirty = cleanPastedHtml(
      '<p style="x" class="y" id="z" onclick="a()" data-x="1">a<svg><circle/></svg><iframe src="//e"></iframe></p>',
    );
    expect(dirty).toBe('<p>a</p>');
  });
});

describe('#234: bounded cost on hostile nesting', () => {
  const nested = (open: string, close: string, depth: number, inner: string) =>
    open.repeat(depth) + inner + close.repeat(depth);

  it('a paste nested deeper than MAX_PASTE_DEPTH is kept as its text after a bounded number of tree queries', () => {
    // Small input (depth 3 * 100 = 300 levels): the bound is asserted by the work done, not by the clock (TS-08).
    const html = nested(
      '<blockquote><ul><li>',
      '</li></ul></blockquote>',
      100,
      'střed <b>tučně</b> a <script>x()</script>konec',
    );
    const one = vi.spyOn(Element.prototype, 'querySelector');
    const all = vi.spyOn(Element.prototype, 'querySelectorAll');
    const walkers = vi.spyOn(Document.prototype, 'createTreeWalker');
    try {
      expect(cleanPastedHtml(html)).toBe('<p>střed tučně a konec</p>'); // the script is dropped, the rest is text
      // Past the bound only the marker check, the depth pass and one text walk run. Without the bound the cleaning
      // steps query the subtree of every block (hundreds of calls at this size).
      expect(one.mock.calls.length + all.mock.calls.length).toBeLessThanOrEqual(5);
      expect(walkers.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('text of a too deep paste is escaped, never markup', () => {
    const html = nested('<div>', '</div>', MAX_PASTE_DEPTH + 5, '&lt;img src=x onerror=a()&gt;');
    expect(cleanPastedHtml(html)).toBe('<p>&lt;img src=x onerror=a()&gt;</p>');
  });

  it('a document at the limit is still cleaned as a document', () => {
    const html = nested('<div>', '</div>', MAX_PASTE_DEPTH - 2, '<p><b>tučně</b></p>');
    expect(cleanPastedHtml(html)).toBe('<p><b>tučně</b></p>');
  });
});

describe('#234: isPictureOnlyHtml ("Copy image" from a web page)', () => {
  it('one picture without text is a picture paste; text, two pictures, no picture or a big document are not', () => {
    expect(isPictureOnlyHtml('<meta charset="utf-8"><img src="https://example.org/a.png" alt="A">')).toBe(true);
    expect(isPictureOnlyHtml('<a href="https://example.org"><img src="https://example.org/a.png"></a>')).toBe(true);
    expect(isPictureOnlyHtml('<p>Popisek</p><img src="https://example.org/a.png">')).toBe(false);
    expect(isPictureOnlyHtml('<img src="a.png"><img src="b.png">')).toBe(false);
    expect(isPictureOnlyHtml('<p>jen text</p>')).toBe(false);
    expect(isPictureOnlyHtml(`<img src="a.png">${' '.repeat(20_000)}`)).toBe(false);
  });
});

describe('#373: a link without a scheme to another server', () => {
  const links =
    '<a href="//evil.example">a</a> <a href="/\\evil.example">b</a> <a href=" \\\\EVIL.example ">c</a> ' +
    '<a href="/chapters/ch-1">e</a>';
  // The stored text itself (parseInline would drop such a link again and hide what the editor kept).
  const hrefs = (block: ContentBlock | undefined) => [...text(block).matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

  it('a pasted page loses the link and keeps the text; a relative link stays', () => {
    const tracked = '<a href="https://www.google.com/url?q=//evil.example">d</a>';
    const { blocks } = paste(`<p>${links} ${tracked}</p>`);
    expect(hrefs(blocks[0])).toEqual(['/chapters/ch-1']);
    expect(text(blocks[0])).toContain('a b c');
    expect(text(blocks[0])).toMatch(/ d$/);
  });

  it('a copy from our own editor (kept as it is) goes through the link check of the editor too', () => {
    const { blocks } = paste(`<p data-pm-slice="1 1 []">${links}</p>`);
    expect(hrefs(blocks[0])).toEqual(['/chapters/ch-1']);
    expect(text(blocks[0])).toContain('a b c');
  });
});
