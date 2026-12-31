// @vitest-environment jsdom
// Undo and redo never leave the author about to rename a subchapter (CH-060): generated sequences of edits (fixed seeds),
// and after every Undo and Redo the next letter is tried.
import { afterEach, describe, expect, it } from 'vitest';
import { closeHistory, redo, redoDepth, undo, undoDepth } from '@tiptap/pm/history';
import type { Node as PmNode } from '@tiptap/pm/model';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import type { ChapterContent, ContentBlock } from '@mish/content';
import { createChapterEditor } from '../../../src/editor/content/createEditor';
import { EndLine, insertPicture, partsOf, setByPart, shownPart } from '../../../src/editor/content/parts';

globalThis.ClipboardEvent ??= class extends Event {} as unknown as typeof ClipboardEvent;

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const p = (id: string, text: string): ContentBlock => ({ id, type: 'paragraph', data: { text } });
const h = (id: string, text: string): ContentBlock => ({ id, type: 'header', data: { text, level: 1 } });
const image = (id: string): ContentBlock => ({
  id,
  type: 'image',
  data: { file: { url: PNG }, alt: 'o', caption: '' },
});
const DOCS: ContentBlock[][] = [
  [h('a', 'Alfa'), image('i1'), h('b', 'Beta'), p('b1', 'dva')],
  [h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Beta'), p('b1', 'dva')],
  [h('a', 'Alfa'), image('i1')],
  [p('i', 'Úvod'), h('a', 'Alfa'), p('a1', 'jedna'), image('i1'), h('b', 'Beta'), h('c', 'Gama'), p('c1', 'tri')],
];

let editor: Editor;
afterEach(() => editor.destroy());

/** mulberry32: the same sequence for the same seed. */
function random(seed: number) {
  let a = seed;
  return (below: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) % below) | 0;
  };
}

const names = (doc: PmNode) =>
  new Map(
    doc.content.content.flatMap((node) =>
      node.type.name === 'heading' ? [[String(node.attrs['bid']), node.textContent] as const] : [],
    ),
  );
const partText = (doc: PmNode, key: string) => {
  const part = partsOf(doc).find((x) => x.key === key);
  return part ? JSON.stringify(doc.slice(part.from, part.to).content.toJSON()) : null;
};
const press = (key: string) =>
  editor.view.someProp('handleKeyDown', (f) => f(editor.view, new KeyboardEvent('keydown', { key })));
const type = (text: string) => {
  const { from, to } = editor.state.selection;
  const plain = () => editor.state.tr.insertText(text);
  if (!editor.view.someProp('handleTextInput', (f) => f(editor.view, from, to, text, plain)))
    editor.view.dispatch(plain());
};

/** A caret anywhere in sight, or a picture selected. */
function move(next: ReturnType<typeof random>) {
  const { doc } = editor.state;
  const shown = shownPart(editor.state);
  const byPart = editor.view.dom.querySelector(':scope > [hidden]') !== null;
  const spots: (TextSelection | NodeSelection)[] = [];
  doc.descendants((node, pos) => {
    if (byPart && (pos < shown.from || pos >= shown.to)) return false;
    if (node.type.name === 'image') spots.push(NodeSelection.create(doc, pos));
    if (!node.isTextblock) return true;
    for (const at of [0, node.content.size >> 1, node.content.size])
      spots.push(TextSelection.create(doc, pos + 1 + at));
    return false;
  });
  if (spots.length > 0) editor.view.dispatch(editor.state.tr.setSelection(spots[next(spots.length)]!));
}

const EDITS: ((next: ReturnType<typeof random>) => void)[] = [
  () => type('cd'),
  () => editor.commands.keyboardShortcut('Enter'),
  () => editor.view.pasteHTML('<p>x</p><p>y</p>'),
  () => editor.view.pasteHTML('<table><tr><td>t</td></tr></table>'),
  () => editor.view.pasteHTML(`<img src="${PNG}">`),
  () => editor.view.pasteHTML('<h1>Nova</h1><p>n</p>'),
  () => insertPicture(editor.chain(), editor.state, { src: PNG, alt: 'o', caption: '' }).run(),
  () => press('ArrowDown'),
  () => {
    const { selection } = editor.state;
    if (editor.commands.keyboardShortcut('Backspace') && editor.state.selection !== selection) return;
    const { $from, from, empty } = editor.state.selection;
    if (!empty) editor.view.dispatch(editor.state.tr.deleteSelection());
    else if ($from.parentOffset > 0) editor.view.dispatch(editor.state.tr.delete(from - 1, from));
  },
];

/** One generated sequence; what it did is in `log`. */
function run(seed: number, on: boolean, log: string[]) {
  const next = random(seed);
  editor = createChapterEditor({
    element: document.body.appendChild(document.createElement('div')),
    content: { blocks: DOCS[next(DOCS.length)]! } as ChapterContent,
    label: 'Obsah',
    captionLabels: { table: 'Tabulka', quote: 'Citát' },
    onAreaLinkRequest: () => undefined,
  });
  if (on) setByPart(editor.view, true);
  // jsdom lays nothing out: the edge of a line is the edge of its block.
  editor.view.endOfTextblock = (dir) => {
    const { $from } = editor.state.selection;
    return (
      $from.parentOffset === (dir === 'up' || dir === 'left' || dir === 'backward' ? 0 : $from.parent.content.size)
    );
  };
  const first = editor.state.doc;
  // The names the author's caret was in, by the document it was before an edit.
  const stood: { doc: PmNode; bid: string }[] = [];

  const check = (before: PmNode, key: string, undone: boolean) => {
    const { doc, selection } = editor.state;
    const now = names(doc);
    if (!(selection instanceof EndLine) && selection.$from.parent.type.name === 'heading') {
      const bid = String(selection.$from.parent.attrs['bid']);
      const changed = names(before).get(bid) !== now.get(bid);
      const author = undone && stood.some((s) => s.bid === bid && s.doc.eq(doc));
      if (!changed && !author) {
        const typed = editor.state.applyTransaction(editor.state.tr.insertText('§')).state.doc;
        expect(names(typed), `renames ${now.get(bid)}: ${log.join(' ')}`).toEqual(now);
      }
    }
    if (on) {
      const to = shownPart(editor.state).key;
      if (to !== key && partText(doc, key) !== null)
        expect(partText(doc, to), `jumps to an untouched part: ${log.join(' ')}`).not.toBe(partText(before, to));
    }
  };
  const history = (undone: boolean) => {
    const { doc } = editor.state;
    const key = shownPart(editor.state).key;
    if (!(undone ? undo : redo)(editor.state, editor.view.dispatch)) return;
    log.push(undone ? 'undo' : 'redo');
    check(doc, key, undone);
  };

  for (let step = 0, steps = 5 + next(8); step < steps; step++) {
    const what = next(EDITS.length + 8);
    if (what < EDITS.length) {
      const { doc, selection } = editor.state;
      const heading = selection.$from.parent.type.name === 'heading' && !(selection instanceof EndLine);
      EDITS[what]!(next);
      log.push(`e${what}`);
      if (heading && editor.state.doc !== doc) stood.push({ doc, bid: String(selection.$from.parent.attrs['bid']) });
    } else if (what < EDITS.length + 3) {
      move(next);
      log.push(`move@${editor.state.selection.from}`);
    } else history(what < EDITS.length + 6 || redoDepth(editor.state) === 0);
    if (next(10) < 7) editor.view.dispatch(closeHistory(editor.state.tr));
  }
  // There and back and there again, then all the way back.
  for (const undone of [true, false, true, true, false, true]) history(undone);
  while (undoDepth(editor.state) > 0) history(true);
  expect(editor.state.doc.toJSON(), `undo all: ${log.join(' ')}`).toEqual(first.toJSON());
  editor.destroy();
}

describe.each([
  ['the whole chapter', false],
  ['by subchapter', true],
])('generated edits with undo and redo, %s', (_name, on) => {
  it('never leaves the next letter to change a name the step did not touch', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const log: string[] = [`seed ${seed}`];
      try {
        run(seed, on, log);
      } catch (error) {
        throw new Error(`${log.join(' ')}: ${(error as Error).message.slice(0, 600)}`, { cause: error });
      }
    }
    run(1, on, []);
  });
});
