// @vitest-environment jsdom
// Only an edit made in a name changes it (CH-060): generated sequences of edits (fixed seeds); after every edit, Undo and
// Redo the next letter is tried.
import { afterEach, describe, expect, it } from 'vitest';
import { closeHistory, redo, redoDepth, undo, undoDepth } from '@tiptap/pm/history';
import type { Node as PmNode } from '@tiptap/pm/model';
import { NodeSelection, TextSelection, type Selection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import type { ChapterContent, ContentBlock } from '@mish/content';
import { createChapterEditor } from '../../../src/editor/content/createEditor';
import { EndLine, insertPicture, movePart, partsOf, setByPart, shownPart } from '../../../src/editor/content/parts';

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
const byPartNow = () => editor.view.dom.querySelector(':scope > [hidden]') !== null;

/** Every place for a caret in sight, and every picture. */
function spots(): (TextSelection | NodeSelection)[] {
  const { doc } = editor.state;
  const shown = shownPart(editor.state);
  const byPart = byPartNow();
  const found: (TextSelection | NodeSelection)[] = [];
  doc.descendants((node, pos) => {
    if (byPart && (pos < shown.from || pos >= shown.to)) return false;
    if (node.type.name === 'image') found.push(NodeSelection.create(doc, pos));
    if (!node.isTextblock) return true;
    for (const at of [0, node.content.size >> 1, node.content.size])
      found.push(TextSelection.create(doc, pos + 1 + at));
    return false;
  });
  return found;
}

/** From one place in sight to another. */
function select(next: ReturnType<typeof random>) {
  const all = spots();
  if (all.length === 0) return;
  const [a, b] = [all[next(all.length)]!, all[next(all.length)]!];
  const range = TextSelection.between(a.$from, b.$from);
  editor.view.dispatch(editor.state.tr.setSelection(range));
}

/** The selection dragged to another place, as the browser's drop reaches ProseMirror. */
function drag(next: ReturnType<typeof random>): number | null {
  const all = spots();
  const { view } = editor;
  const { selection } = view.state;
  if (all.length === 0 || selection.empty) return null;
  const to = all[next(all.length)]!.from;
  const slice = selection.content();
  const node = selection instanceof NodeSelection ? selection : undefined;
  view.dragging = { slice, move: true, node } as unknown as typeof view.dragging;
  view.posAtCoords = () => ({ pos: to, inside: -1, affinity: 1 });
  const data = { files: [], types: [], getData: () => '' };
  const event = new MouseEvent('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: data });
  view.dom.dispatchEvent(event);
  view.dragging = null;
  return to;
}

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
  const all = spots();
  if (all.length > 0) editor.view.dispatch(editor.state.tr.setSelection(all[next(all.length)]!));
}

const BACKSPACE = 8;
const MOVE_PART = 13;

/** An edit; a drag says where it dropped. */
const EDITS: ((next: ReturnType<typeof random>) => unknown)[] = [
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
  // Cut: what ProseMirror does with the selection.
  () => !editor.state.selection.empty && editor.view.dispatch(editor.state.tr.deleteSelection()),
  () => editor.commands.toggleBulletList(),
  () =>
    editor.commands.insertContent({
      type: 'table',
      content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }] }],
    }),
  () => editor.commands.deleteTable(),
  (next) => {
    const titled = partsOf(editor.state.doc).filter((part) => part.key !== '');
    if (titled.length > 0) movePart(editor.view, titled[next(titled.length)]!.key, next(2) === 0 ? -1 : 1);
  },
  drag,
];

/**
 * What one edit may do to the subchapters: a name changes, or a subchapter is gone, only where the selection (or the
 * drop) reached it, and the caret is not sent into a name for the next letter to change.
 */
function checkEdit(what: number, before: PmNode, was: Selection, dropped: unknown, log: string) {
  const { doc, selection } = editor.state;
  const now = names(doc);
  const { $from } = was;
  const line = was instanceof EndLine;
  const backspace = what === BACKSPACE && was.empty && !line;
  // Backspace at the start of a block reaches the one above it.
  const from = backspace && $from.parentOffset === 0 && $from.depth > 0 ? $from.before() - 1 : was.from;
  before.forEach((node, pos) => {
    if (node.type.name !== 'heading' || what === MOVE_PART) return;
    const bid = String(node.attrs['bid']);
    if (now.get(bid) === node.textContent) return;
    const end = pos + node.nodeSize;
    const reached = !line && from < end && was.to > pos;
    const landed = typeof dropped === 'number' && dropped > pos && dropped < end;
    expect(reached || landed, `${now.has(bid) ? 'renames' : 'removes'} ${node.textContent}: ${log}`).toBe(true);
  });
  if (what === MOVE_PART || selection instanceof EndLine || selection.$from.parent.type.name !== 'heading') return;
  const bid = String(selection.$from.parent.attrs['bid']);
  const stayed = !line && $from.parent.type.name === 'heading' && $from.parent.attrs['bid'] === bid;
  const wentUp = backspace && $from.depth === 1 && $from.parent.content.size === 0;
  if (stayed || wentUp || typeof dropped === 'number' || names(before).get(bid) !== now.get(bid)) return;
  const typed = editor.state.applyTransaction(editor.state.tr.insertText('§')).state.doc;
  expect(names(typed), `typing renames ${now.get(bid)}: ${log}`).toEqual(now);
}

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
  editor.view.setProps({ handleScrollToSelection: () => true });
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
      // A subchapter taken away or moved is a change at the seam of its neighbours, which stay as they were.
      const gone = [...names(before).keys()].join() !== [...now.keys()].join();
      if (to !== key && partText(doc, key) !== null && !gone && !doc.eq(before))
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
    const what = next(EDITS.length + 11);
    if (what < EDITS.length) {
      const { doc, selection } = editor.state;
      const heading = selection.$from.parent.type.name === 'heading' && !(selection instanceof EndLine);
      const dropped = EDITS[what]!(next);
      log.push(`e${what}`);
      if (editor.state.doc !== doc) checkEdit(what, doc, selection, dropped, log.join(' '));
      if (heading && editor.state.doc !== doc) stood.push({ doc, bid: String(selection.$from.parent.attrs['bid']) });
    } else if (what < EDITS.length + 3) {
      move(next);
      log.push(`move@${editor.state.selection.from}`);
    } else if (what < EDITS.length + 6) {
      select(next);
      log.push(`select@${editor.state.selection.from}-${editor.state.selection.to}`);
    } else history(what < EDITS.length + 9 || redoDepth(editor.state) === 0);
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
  it('never leaves the next letter to change a name the step did not touch', { timeout: 500000 }, () => {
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
