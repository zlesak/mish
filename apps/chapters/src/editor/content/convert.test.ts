// @vitest-environment jsdom
// Round trip block JSON -> Tiptap -> block JSON through the real editor configuration (createEditor.ts): ids, every
// block type, inline marks, area links, and the real Moodle book of the M2-11 import (telencephalon, images replaced by
// a 1x1 PNG to keep the fixture small), incl. the spaces after <br> that ProseMirror's whitespace collapsing lost
// in the spike.
import { afterEach, describe, expect, it } from 'vitest';
import { parseInline, type ChapterContent, type InlineNode } from '@mish/content';
import { parseContent } from '@mish/content/schema';
import legacy from '../../../../../packages/content/src/test/fixtures/legacy-chapter.json';
import telencephalon from './fixtures/telencephalon-blocks.json';
import { fromEditorHtml, toEditorHtml } from './convert';
import { createChapterEditor } from './createEditor';
import type { Editor } from '@tiptap/core';

const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const area =
  '<mark class="texture-link" data-model-id="femur" data-texture-id="mask" data-color="#ff0000">chocholík</mark>';
const sample: ChapterContent = {
  blocks: [
    { id: 'h1a', type: 'header', data: { text: 'Hlavice', level: 1 } },
    {
      id: 'p1',
      type: 'paragraph',
      data: {
        text: `Text <b>tučně</b>, <i>kurzíva</i>, <u>pod</u>, <s>škrt</s>, <code>x</code>, ${area} a <a href="https://example.org/a?b=1&amp;c=2">odkaz</a>.<br> Další řádek.`,
      },
    },
    { id: 'h2a', type: 'header', data: { text: 'Krček', level: 2 } },
    { id: 'h3a', type: 'header', data: { text: 'Detail', level: 3 } },
    { id: 'h4a', type: 'header', data: { text: 'Poznámka', level: 4 } },
    {
      id: 'l1',
      type: 'list',
      data: {
        style: 'ordered',
        meta: { start: 3, counterType: 'upper-roman' },
        items: [
          { content: 'jedna', items: [{ content: 'vnořená <b>b</b>', items: [] }] },
          { content: 'dvě<br>řádky', items: [] },
        ],
      },
    },
    { id: 'l2', type: 'list', data: { style: 'unordered', items: [{ content: 'a', items: [] }] } },
    { id: 'q1', type: 'quote', data: { text: 'Citát', caption: 'Autor', alignment: 'center' } },
    { id: 'c1', type: 'code', data: { code: 'if (a < b && c > d) {\n  return "x";\n}' } },
    {
      id: 't1',
      type: 'table',
      data: {
        withHeadings: true,
        content: [
          ['A', 'B'],
          ['1', `2 ${area}`],
        ],
        caption: 'Úpony',
      },
    },
    { id: 'i1', type: 'image', data: { file: { url: PNG }, alt: 'Řez mozkem', caption: 'Obr. 1', withBorder: true } },
    { id: 'u1', type: 'unconverted', data: { origin: 'moodle', text: 'Vložené video <iframe>' } },
  ],
};

/**
 * An inline field as runs of text with their set of marks: equal runs = equal text for a reader. Only the nesting
 * order of marks and a mark repeated inside itself (`<b>a<b>b</b></b>`) may differ (`<b><a>` and `<a><b>`; ProseMirror orders marks by rank), which is not a loss.
 */
function runs(html: string): string[] {
  const out: { text: string; marks: string }[] = [];
  const walk = (nodes: readonly InlineNode[], marks: string[]) => {
    for (const node of nodes) {
      if (node.kind === 'text' || node.kind === 'br') {
        const text = node.kind === 'br' ? '\n' : node.text;
        const key = [...new Set(marks)].sort().join('|');
        const last = out.at(-1);
        if (last && last.marks === key) last.text += text;
        else out.push({ text, marks: key });
        continue;
      }
      const mark =
        node.kind === 'format'
          ? node.tag
          : node.kind === 'link'
            ? `a:${node.href}`
            : `area:${JSON.stringify(node.area)}`;
      walk(node.children, [...marks, mark]);
    }
  };
  walk(parseInline(html), []);
  return out.map((r) => `${r.marks}:${r.text}`);
}
const INLINE_KEYS = new Set(['text', 'caption', 'content']);
/** The document with every inline field as runs (code text and other values unchanged). */
function canonical(content: ChapterContent): unknown {
  const visit = (value: unknown, key = ''): unknown => {
    if (typeof value === 'string') return INLINE_KEYS.has(key) ? runs(value) : value;
    if (Array.isArray(value)) return value.map((v) => (key === 'content' ? visit(v, 'content') : visit(v)));
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, k)]));
    return value;
  };
  return visit(content);
}

let editor: Editor | undefined;
afterEach(() => editor?.destroy());

/** The document as the server stores it (parseContent sanitizes), the reference of a lossless round trip. */
function stored(content: unknown): ChapterContent {
  const parsed = parseContent(content);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return parsed.content;
}

function roundTrip(content: ChapterContent): ChapterContent {
  const element = document.createElement('div');
  document.body.append(element);
  editor = createChapterEditor({
    element,
    content,
    label: 'Obsah',
    onAreaLinkRequest: () => undefined,
    captionLabels: { table: 'Popisek', quote: 'Autor' },
  });
  return stored(fromEditorHtml(editor.getHTML()));
}

describe('block JSON <-> Tiptap', () => {
  it('every block type, mark, area link, id and caption survives', () => {
    const input = stored(sample);
    expect(roundTrip(input)).toEqual(input);
  });

  it('the old system fixture survives', () => {
    // Old images have no alt; the M2-11 import gives them alt "" (the check then warns), as here.
    const blocks = (legacy as { blocks: { type: string; data: Record<string, unknown> }[] }).blocks.map((b) =>
      b.type === 'image' ? { ...b, data: { alt: '', ...b.data } } : b,
    );
    const input = stored({ ...legacy, blocks });
    expect(canonical(roundTrip(input))).toEqual(canonical({ blocks: input.blocks }));
  });

  it('the Moodle book (telencephalon, 224 blocks) survives, incl. the space after <br>', () => {
    const input = stored(telencephalon);
    const withSpace = input.blocks.filter((b) => b.type === 'paragraph' && /<br> \S/.test(b.data.text));
    expect(withSpace.length).toBeGreaterThanOrEqual(3);
    const output = roundTrip(input);
    expect(output.blocks.map((b) => b.id)).toEqual(input.blocks.map((b) => b.id));
    expect(canonical(output)).toEqual(canonical(input));
  });

  it('mutant: without preserveWhitespace the space after <br> is lost (the spike finding)', () => {
    const input = stored({ blocks: [{ id: 'p', type: 'paragraph', data: { text: 'a<br> b' } }] });
    const body = new DOMParser().parseFromString(toEditorHtml(input), 'text/html').body;
    const element = document.createElement('div');
    editor = createChapterEditor({
      element,
      content: { blocks: [] },
      label: 'x',
      onAreaLinkRequest: () => undefined,
      captionLabels: { table: '', quote: '' },
    });
    editor.commands.setContent(body.innerHTML, { parseOptions: { preserveWhitespace: false } });
    expect(fromEditorHtml(editor.getHTML()).blocks[0]).toMatchObject({ data: { text: 'a<br>b' } });
  });

  it('a split or pasted block gets a new id; the first keeps its own', () => {
    const doc = fromEditorHtml('<p data-bid="a1">x</p><p data-bid="a1">y</p><h1>z</h1><p data-bid="bad id">w</p>');
    expect(doc.blocks[0]!.id).toBe('a1');
    expect(new Set(doc.blocks.map((b) => b.id)).size).toBe(4);
    expect(doc.blocks.every((b) => /^[A-Za-z0-9_-]{1,64}$/.test(b.id))).toBe(true);
  });

  it('a caption without its table becomes a paragraph; an empty one disappears', () => {
    const doc = fromEditorHtml(
      '<p data-bid="a">x</p><div data-caption-kind="table">Popis</div><div data-caption-kind="quote"></div>',
    );
    expect(doc.blocks.map((b) => b.type)).toEqual(['paragraph', 'paragraph']);
  });

  it('a new block typed in the editor gets an id at once, and keeps it (subchapter models depend on it)', () => {
    roundTrip(stored({ blocks: [{ id: 'p', type: 'paragraph', data: { text: 'a' } }] }));
    editor!.commands.setTextSelection(2);
    editor!.commands.splitBlock();
    editor!.commands.insertContent('nový');
    const first = fromEditorHtml(editor!.getHTML());
    const second = fromEditorHtml(editor!.getHTML());
    expect(first.blocks).toHaveLength(2);
    expect(first.blocks[0]!.id).toBe('p');
    expect(first.blocks[1]!.id).not.toBe('p');
    expect(second.blocks[1]!.id).toBe(first.blocks[1]!.id);
  });
});
