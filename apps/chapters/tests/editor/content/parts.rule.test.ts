// @vitest-environment jsdom
// The one rule of "by subchapter" (CH-060), over many places and many edits: the parts around the shown one stay as
// they were, the selection stays in the shown one, its heading stays first and no text of it is lost by adding.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { undo } from '@tiptap/pm/history';
import { DOMParser } from '@tiptap/pm/model';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import type { ChapterContent, ContentBlock } from '@mish/content';
import { createChapterEditor } from '../../../src/editor/content/createEditor';
import { insertBlock, openPart, partsOf, setByPart, shownPart } from '../../../src/editor/content/parts';

globalThis.ClipboardEvent ??= class extends Event {} as unknown as typeof ClipboardEvent;

const p = (id: string, text: string): ContentBlock => ({ id, type: 'paragraph', data: { text } });
const h = (id: string, text: string): ContentBlock => ({ id, type: 'header', data: { text, level: 1 } });
const table = (id: string): ContentBlock => ({
  id,
  type: 'table',
  data: { withHeadings: false, content: [['bunka']] },
});
const image = (id: string): ContentBlock => ({
  id,
  type: 'image',
  data: { file: { imageId: 'b'.repeat(24) }, alt: 'obr', caption: '' },
});
const quote = (id: string): ContentBlock => ({ id, type: 'quote', data: { text: 'citat', caption: '' } });

/** Parts of every shape: plain text, only a heading, ending in a table, a picture and a quote. */
const DOCS: Record<string, ContentBlock[]> = {
  text: [
    p('i', 'uvod'),
    h('a', 'Alfa'),
    p('a1', 'jedna'),
    h('b', 'Beta'),
    p('b1', 'dva'),
    h('c', 'Gama'),
    p('c1', 'tri'),
  ],
  headings: [h('a', 'Alfa'), h('b', 'Beta'), h('c', 'Gama')],
  table: [p('i', 'uvod'), table('t0'), h('a', 'Alfa'), p('a1', 'jedna'), table('t1'), h('b', 'Beta'), table('t2')],
  image: [image('m0'), h('a', 'Alfa'), image('m1'), h('b', 'Beta'), p('b1', 'dva'), image('m2')],
  quote: [quote('q0'), h('a', 'Alfa'), quote('q1'), h('b', 'Beta'), p('b1', 'dva')],
};

const TABLE = [
  {
    type: 'table',
    content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }] }],
  },
  { type: 'caption', attrs: { kind: 'table' } },
];
const IMAGE = { type: 'image', attrs: { src: 'blob:x', imageId: 'a'.repeat(24), alt: 'o', caption: '' } };

const key = (editor: Editor, name: string) => editor.commands.keyboardShortcut(name);
/** A drop of dragged HTML at `pos` (jsdom has no layout: the place is given). */
function drop(editor: Editor, pos: number, html: string) {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  const slice = DOMParser.fromSchema(editor.schema).parseSlice(holder);
  vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos, inside: -1, affinity: 1 });
  const event = new Event('drop', { cancelable: true }) as DragEvent;
  if (!editor.view.someProp('handleDrop', (f) => f(editor.view, event, slice, false)))
    editor.view.dispatch(editor.state.tr.replaceRange(pos, pos, slice));
}

/** Every way of adding something; none may lose text of the shown part. */
const ADD: Record<string, (editor: Editor) => unknown> = {
  table: (e) => insertBlock(e.chain(), e.state, TABLE).run(),
  image: (e) => insertBlock(e.chain(), e.state, IMAGE).run(),
  codeBlock: (e) => insertBlock(e.chain(), e.state, { type: 'codeBlock' }, 1).run(),
  enter: (e) => key(e, 'Enter'),
  modEnter: (e) => key(e, 'Mod-Enter'),
  pasteTable: (e) => e.view.pasteHTML('<table><tr><td>vlozeno</td></tr></table>'),
  pastePicture: (e) => e.view.pasteHTML(`<div data-unconverted="moodle" data-text="vlozeno"></div>`),
  pasteParagraphs: (e) => e.view.pasteHTML('<p>vlozeno</p><p>druhe</p>'),
  pasteHeadings: (e) => e.view.pasteHTML('<h1>Nova</h1><p>vlozeno</p><h1>Dalsi</h1><p>druhe</p>'),
  pasteText: (e) => e.view.pasteText('vlozeno\ndruhe'),
  pasteWord: (e) => e.view.pasteText('vlozeno'),
  type: (e) => e.view.dispatch(e.state.tr.insertText('x')),
  dropTable: (e) => drop(e, e.state.selection.from, '<table><tr><td>vlozeno</td></tr></table>'),
};
/** Ways of removing and joining: they may take text of the shown part, never of another. */
const REMOVE: Record<string, (editor: Editor) => unknown> = {
  backspace: (e) => key(e, 'Backspace'),
  delete: (e) => key(e, 'Delete'),
  joinBack: (e) => e.commands.joinBackward(),
  joinForward: (e) => e.commands.joinForward(),
  cutAll: (e) => (key(e, 'Mod-a'), key(e, 'Backspace')),
};

let editor: Editor;
afterEach(() => editor.destroy());

function start(blocks: ContentBlock[]) {
  editor = createChapterEditor({
    element: document.body.appendChild(document.createElement('div')),
    content: { blocks } as ChapterContent,
    label: 'Obsah',
    captionLabels: { table: 'Tabulka', quote: 'Citát' },
    onAreaLinkRequest: () => undefined,
  });
  setByPart(editor.view, true);
  return editor;
}

/** Every caret place of the shown part, thinned to its start, middle and end of each text, and whole nodes. */
function places(part: { from: number; to: number }) {
  const found = new Set<number>();
  editor.state.doc.nodesBetween(part.from, part.to, (node, pos) => {
    if (!node.isTextblock || pos < part.from) return true;
    for (const at of [pos + 1, pos + 1 + (node.content.size >> 1), pos + 1 + node.content.size]) found.add(at);
    return false;
  });
  const selections = [...found].map((pos) => () => TextSelection.create(editor.state.doc, pos));
  editor.state.doc.forEach((node, offset) => {
    if (offset >= part.from && offset < part.to && node.type.name === 'image')
      selections.push(() => NodeSelection.create(editor.state.doc, offset) as unknown as TextSelection);
  });
  return selections;
}

/** The document without the ids the editor gives to paragraphs inside other blocks. */
const stored = (doc: Editor['state']['doc']) => JSON.stringify(doc.toJSON(), (k, v) => (k === 'bid' ? undefined : v));
const selectionFrom = () => editor.state.selection.from;
const blocks = () => editor.state.doc.content.content;
const around = (from: number, to: number) => {
  const before = editor.state.doc.resolve(from).index(0);
  const after =
    blocks().length - (to >= editor.state.doc.content.size ? blocks().length : editor.state.doc.resolve(to).index(0));
  return { before: blocks().slice(0, before), after: blocks().slice(blocks().length - after) };
};
const letters = (nodes: readonly { textContent: string }[]) => [...nodes.map((n) => n.textContent).join('')].sort();

describe.each(Object.entries(DOCS))('a document of %s', (_name, content) => {
  const count = content.filter((b) => b.type === 'header').length + (content[0]!.type === 'header' ? 0 : 1);
  it.each(Array.from({ length: count }, (_, i) => i))('keeps every edit in part %i', (index) => {
    start(content);
    let initial = editor.state.doc;
    expect(partsOf(initial)).toHaveLength(count);
    const problems: string[] = [];
    let tried = 0;
    for (const [group, ops] of [
      ['add', ADD],
      ['remove', REMOVE],
    ] as const) {
      for (const [name, op] of Object.entries(ops)) {
        openPart(editor.view, partsOf(editor.state.doc)[index]!);
        const spots = places(shownPart(editor.state)).length;
        for (let spot = 0; spot < spots; spot++) {
          openPart(editor.view, partsOf(editor.state.doc)[index]!);
          const part = shownPart(editor.state);
          editor.view.dispatch(editor.state.tr.setSelection(places(part)[spot]!()));
          const kept = around(part.from, part.to);
          const own = editor.state.doc.slice(part.from, part.to).content.content;
          // A table pasted into a table replaces its cells: that is the table's own paste.
          if ((name === 'pasteTable' || name === 'dropTable') && editor.isActive('table')) continue;
          tried++;
          const before = editor.state.doc.resolve(selectionFrom()).parent.type.name;
          op(editor);
          const where = `${name} at ${spot} (${before})`;
          const all = blocks();
          const same =
            kept.before.every((node, i) => all[i]!.eq(node)) &&
            kept.after.every((node, i) => all[all.length - kept.after.length + i]!.eq(node));
          if (!same) problems.push(`${where}: another part changed`);
          const shownNow = shownPart(editor.state);
          const { selection } = editor.state;
          if (selection.from < shownNow.from || selection.to > shownNow.to) problems.push(`${where}: selection across`);
          const end = all.slice(0, all.length - kept.after.length).reduce((sum, n) => sum + n.nodeSize, 0);
          if (selection.from >= end && kept.after.length > 0) problems.push(`${where}: selection left forwards`);
          const floor = kept.before.reduce((sum, n) => sum + n.nodeSize, 0);
          const middle = all.slice(kept.before.length, all.length - kept.after.length);
          if (part.key !== '' && middle.some((n) => n.attrs['bid'] === part.key && n.attrs['level'] === 1)) {
            if (middle[0]!.type.name !== 'heading' || middle[0]!.attrs['level'] !== 1)
              problems.push(`${where}: something above the heading`);
            if (selection.from < floor) problems.push(`${where}: selection left backwards`);
          }
          if (group === 'add') {
            const left = letters(middle);
            for (const letter of letters(own)) {
              const at = left.indexOf(letter);
              if (at < 0) {
                problems.push(`${where}: text lost`);
                break;
              }
              left.splice(at, 1);
            }
          }
          // Undo goes back to the document as it was, for the next round.
          while (stored(editor.state.doc) !== stored(initial)) if (!undo(editor.state, editor.view.dispatch)) break;
          if (stored(editor.state.doc) !== stored(initial)) {
            problems.push(
              `${where}: undo does not restore: ${JSON.stringify(editor.state.doc.toJSON()).slice(0, 700)}`,
            );
            editor.destroy();
            start(content);
            initial = editor.state.doc;
            break;
          }
        }
      }
    }
    expect(tried).toBeGreaterThan(10);
    expect(problems).toEqual([]);
  });
});
