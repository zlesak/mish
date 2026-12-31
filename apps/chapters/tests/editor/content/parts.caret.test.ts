// @vitest-environment jsdom
// Where the caret is after an edit in, next to or across a subchapter's name (CH-060), by kind of edit and place, in
// both ways of editing. An edit made in a name leaves the caret in it; one made outside never moves it into a name.
import { afterEach, describe, expect, it } from 'vitest';
import { closeHistory, redo, undo } from '@tiptap/pm/history';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import type { ChapterContent, ContentBlock } from '@mish/content';
import { createChapterEditor } from '../../../src/editor/content/createEditor';
import { EndLine, partsKey, setByPart } from '../../../src/editor/content/parts';

globalThis.ClipboardEvent ??= class extends Event {} as unknown as typeof ClipboardEvent;

const p = (id: string, text: string): ContentBlock => ({ id, type: 'paragraph', data: { text } });
const h = (id: string, text: string): ContentBlock => ({ id, type: 'header', data: { text, level: 1 } });
const DOC = [h('a', 'Alfa'), p('a1', 'jedna'), h('d', 'Delta'), p('d1', 'dva'), h('g', 'Gama'), p('g1', 'tri')];

let editor: Editor;
afterEach(() => editor.destroy());

const at = (text: string, offset: number) => {
  let found = -1;
  editor.state.doc.forEach((node, pos) => {
    if (found < 0 && node.textContent === text) found = pos + 1 + offset;
  });
  return found;
};
const select = (from: number, to = from) =>
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)).setMeta(partsKey, { move: true }),
  );
const PLACES = {
  'start of the name': () => select(at('Delta', 0)),
  'middle of the name': () => select(at('Delta', 2)),
  'end of the name': () => select(at('Delta', 5)),
  'first letters': () => select(at('Delta', 0), at('Delta', 2)),
  'middle letters': () => select(at('Delta', 1), at('Delta', 3)),
  'last letters': () => select(at('Delta', 3), at('Delta', 5)),
  'whole name': () => select(at('Delta', 0), at('Delta', 5)),
  'just before': () => select(at('jedna', 5)),
  'just after': () => select(at('dva', 0)),
  'two names': () => select(at('Delta', 2), at('Gama', 2)),
};
type Place = keyof typeof PLACES;

/** A key, or what the browser does with it where no command of the editor takes it. */
function key(name: 'Backspace' | 'Delete') {
  const { view } = editor;
  if (view.someProp('handleKeyDown', (f) => f(view, new KeyboardEvent('keydown', { key: name })))) return;
  const { from, to, $from } = view.state.selection;
  if (from !== to) view.dispatch(view.state.tr.deleteSelection());
  else if (name === 'Backspace' && $from.parentOffset > 0) view.dispatch(view.state.tr.delete(from - 1, from));
  else if (name === 'Delete' && $from.parentOffset < $from.parent.content.size)
    view.dispatch(view.state.tr.delete(from, from + 1));
}
const type = () => {
  const { from, to } = editor.state.selection;
  const plain = () => editor.state.tr.insertText('Z');
  if (!editor.view.someProp('handleTextInput', (f) => f(editor.view, from, to, 'Z', plain)))
    editor.view.dispatch(plain());
};
/** Two letters dragged from the paragraph under the name to the start of the selection's place. */
function drop() {
  const { view } = editor;
  const to = view.state.selection.from;
  select(at('dva', 1), at('dva', 3));
  const slice = view.state.selection.content();
  view.dragging = { slice, move: true } as unknown as typeof view.dragging;
  view.posAtCoords = () => ({ pos: to, inside: -1, affinity: 1 });
  const event = new MouseEvent('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { files: [], types: [], getData: () => '' } });
  view.dom.dispatchEvent(event);
  view.dragging = null;
}
const step = () => editor.view.dispatch(closeHistory(editor.state.tr));
const KINDS = {
  type,
  Backspace: () => key('Backspace'),
  Delete: () => key('Delete'),
  cut: () => editor.view.dispatch(editor.state.tr.deleteSelection()),
  paste: () => editor.view.pasteText('PP'),
  drop,
  undo: () => {
    key('Delete');
    step();
    undo(editor.state, editor.view.dispatch);
  },
  redo: () => {
    key('Delete');
    step();
    undo(editor.state, editor.view.dispatch);
    redo(editor.state, editor.view.dispatch);
  },
  'change elsewhere': () =>
    editor.view.dispatch(editor.state.tr.insertText('!', at('tri', 3)).setMeta('addToHistory', false)),
};
type Kind = keyof typeof KINDS;

/** The block with the caret, "|" where it is ("[..]" a selection); "line" for the one that is only drawn. */
function caret(): string {
  const { selection, doc } = editor.state;
  if (selection instanceof EndLine) return `line under "${doc.resolve(selection.from).nodeBefore?.textContent}"`;
  const { $from, $to } = selection;
  const block = $from.parent;
  const text = block.textContent;
  const name = block.type.name === 'heading' ? '# ' : '';
  if (selection.empty) return `${name}${text.slice(0, $from.parentOffset)}|${text.slice($from.parentOffset)}`;
  const end = $to.parent === block ? $to.parentOffset : text.length;
  return `${name}${text.slice(0, $from.parentOffset)}[${text.slice($from.parentOffset, end)}]${text.slice(end)}`;
}

function run(kind: Kind, place: Place, on: boolean): string {
  editor = createChapterEditor({
    element: document.body.appendChild(document.createElement('div')),
    content: { blocks: DOC } as ChapterContent,
    label: 'Obsah',
    captionLabels: { table: 'Tabulka', quote: 'Citát' },
    onAreaLinkRequest: () => undefined,
  });
  editor.view.setProps({ handleScrollToSelection: () => true });
  if (on) setByPart(editor.view, true);
  PLACES[place]();
  step();
  KINDS[kind]();
  return caret();
}

/**
 * Per kind of edit, the caret at each place (in the order of PLACES): "#" a name, "|" the caret, "[..]" a selection. A
 * pair is "whole chapter, by subchapter" where they differ: by subchapter nothing reaches into another part, so a
 * selection across two names keeps to its own and typing over such a one is refused.
 */
const TABLE: Record<Kind, (string | readonly [string, string])[]> = {
  // Behind what was typed: the edit's own place, in a name or out of it.
  type: [
    '# Z|Delta',
    '# DeZ|lta',
    '# DeltaZ|',
    '# Z|lta',
    '# DZ|ta',
    '# DelZ|',
    '# Z|',
    'jednaZ|',
    'Z|dva',
    ['# DeZ|ma', '# De[lta]'],
  ],
  // Where the text was taken. At the start of a name or of the line under it the two blocks join, and the caret
  // stays at the seam; by subchapter the join with the part above is refused.
  Backspace: [
    ['jedna|Delta', '# |Delta'],
    '# D|lta',
    '# Delt|',
    '# |lta',
    '# D|ta',
    '# Del|',
    '# |',
    'jedn|',
    '# Delta|dva',
    ['# De|ma', '# De[lta]'],
  ],
  // As Backspace: in the name it stays in the name, however much of it went (an emptied name too).
  Delete: [
    '# |elta',
    '# De|ta',
    '# Delta|dva',
    '# |lta',
    '# D|ta',
    '# Del|',
    '# |',
    ['jedna|Delta', 'jedna|'],
    '|va',
    ['# De|ma', '# De[lta]'],
  ],
  // Where the cut text was; with nothing selected nothing happens.
  cut: [
    '# |Delta',
    '# De|lta',
    '# Delta|',
    '# |lta',
    '# D|ta',
    '# Del|',
    '# |',
    'jedna|',
    '|dva',
    ['# De|ma', '# De[lta]'],
  ],
  // Behind what was pasted, over a selection too.
  paste: [
    '# PP|Delta',
    '# DePP|lta',
    '# DeltaPP|',
    '# PP|lta',
    '# DPP|ta',
    '# DelPP|',
    '# PP|',
    'jednaPP|',
    'PP|dva',
    ['# DePP|ma', '# De[lta]'],
  ],
  // The dropped text stays selected where it landed. By subchapter a drag from a part that is not shown is refused.
  drop: [
    '# [va]Delta',
    '# De[va]lta',
    '# Delta[va]',
    '# [va]Delta',
    '# D[va]elta',
    '# Del[va]ta',
    '# [va]Delta',
    ['jedna[va]', 'd[va]'],
    '[va]d',
    '# De[va]lta',
  ],
  // Of a Delete: where the caret or the selection was before it.
  undo: [
    '# |Delta',
    '# De|lta',
    '# Delta|',
    '# [De]lta',
    '# D[el]ta',
    '# Del[ta]',
    '# [Delta]',
    'jedna|',
    '|dva',
    '# De[lta]',
  ],
  // Of that Delete: where the Delete had left it.
  redo: [
    '# |elta',
    '# De|ta',
    '# Delta|dva',
    '# |lta',
    '# D|ta',
    '# Del|',
    '# |',
    ['jedna|Delta', 'jedna|'],
    '|va',
    ['# De|ma', '# De[lta]'],
  ],
  // Not the author's edit (an upload that finishes): the caret does not move.
  'change elsewhere': [
    '# |Delta',
    '# De|lta',
    '# Delta|',
    '# [De]lta',
    '# D[el]ta',
    '# Del[ta]',
    '# [Delta]',
    'jedna|',
    '|dva',
    ['# De[lta]', '# De|lta'],
  ],
};

describe.each(Object.keys(TABLE) as Kind[])('where the caret is after: %s', (kind) => {
  it.each((Object.keys(PLACES) as Place[]).map((place, i) => [place, TABLE[kind][i]!] as const))(
    '%s',
    (place, expected) => {
      const [whole, byPart] = typeof expected === 'string' ? [expected, expected] : expected;
      expect(run(kind, place, false), 'whole chapter').toBe(whole);
      editor.destroy();
      expect(run(kind, place, true), 'by subchapter').toBe(byPart);
    },
  );
});

describe.each([
  ['the whole chapter', false],
  ['by subchapter', true],
])('a change from elsewhere, %s', (_name, on) => {
  it('leaves the line that Delete kept above a name', () => {
    run('cut', 'just before', on);
    editor.view.dispatch(editor.state.tr.split(at('jedna', 5)));
    // The empty line that came of it, between the text and the name.
    select(at('jedna', 5) + 2);
    key('Delete');
    expect(caret()).toBe('line under "jedna"');
    KINDS['change elsewhere']();
    expect(caret()).toBe('line under "jedna"');
  });

  it('leaves a selected picture selected', () => {
    run('cut', 'just after', on);
    const image = editor.state.schema.nodes['image']!.create({ src: 'data:image/png;base64,iVBORw0KGgo=', alt: 'o' });
    const under = at('jedna', 5) + 1;
    editor.view.dispatch(editor.state.tr.insert(under, image).setMeta(partsKey, { move: true }));
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, under)).setMeta(partsKey, { move: true }),
    );
    KINDS['change elsewhere']();
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    expect(editor.state.selection.from).toBe(under);
  });
});
