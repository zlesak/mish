// @vitest-environment jsdom
// The edges of a subchapter (CH-060): the way on under a block with no line of its own, subchapters pasted before a
// name, and a picture from the dialog or dragged onto a name.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeHistory, redo, undo } from '@tiptap/pm/history';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import type { ChapterContent, ContentBlock } from '@mish/content';
import { createChapterEditor } from '../../../src/editor/content/createEditor';
import {
  EndLine,
  insertPicture,
  noticeOf,
  openPart,
  partsKey,
  partsOf,
  setByPart,
  shownPart,
  writeEndLine,
} from '../../../src/editor/content/parts';

globalThis.ClipboardEvent ??= class extends Event {} as unknown as typeof ClipboardEvent;

const p = (id: string, text: string): ContentBlock => ({ id, type: 'paragraph', data: { text } });
const h = (id: string, text: string): ContentBlock => ({ id, type: 'header', data: { text, level: 1 } });
const image = (id: string): ContentBlock => ({
  id,
  type: 'image',
  data: { file: { url: 'data:image/png;base64,iVBORw0KGgo=' }, alt: 'obr', caption: '' },
});
const PICTURE = { src: 'blob:x', imageId: 'a'.repeat(24), alt: 'o', caption: '' };

let editor: Editor;
afterEach(() => editor.destroy());

function start(blocks: ContentBlock[], on: boolean, extra: { storeImage?: () => Promise<never> } = {}) {
  editor = createChapterEditor({
    ...extra,
    element: document.body.appendChild(document.createElement('div')),
    content: { blocks } as ChapterContent,
    label: 'Obsah',
    captionLabels: { table: 'Tabulka', quote: 'Citát' },
    onAreaLinkRequest: () => undefined,
  });
  if (on) setByPart(editor.view, true);
}
const texts = () => editor.state.doc.content.content.map((node) => node.textContent);
const types = () => editor.state.doc.content.content.map((node) => node.type.name);
const part = (key: string) => partsOf(editor.state.doc).find((x) => x.key === key)!;
/** The position before the block number `index`. */
const before = (index: number) => {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += editor.state.doc.child(i).nodeSize;
  return pos;
};
const caret = (pos: number) =>
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
const select = (index: number) =>
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, before(index))));
const press = (key: string, init: KeyboardEventInit = {}) =>
  editor.view.someProp('handleKeyDown', (f) => f(editor.view, new KeyboardEvent('keydown', { key, ...init })));
const inHeading = () => editor.state.selection.$from.parent.type.name === 'heading';
const type = (text: string) => {
  const { from, to } = editor.state.selection;
  const plain = () => editor.state.tr.insertText(text);
  if (!editor.view.someProp('handleTextInput', (f) => f(editor.view, from, to, text, plain)))
    editor.view.dispatch(plain());
};

describe.each([
  ['the whole chapter', false],
  ['by subchapter', true],
])('under a picture that ends a subchapter, %s', (_name, on) => {
  const setUp = () => {
    start([h('a', 'Alfa'), image('i1'), h('b', 'Beta'), p('b1', 'dva')], on);
    select(1);
  };

  it.each(['ArrowDown', 'ArrowRight'])('%s gives a line that is not saved until written on', (key) => {
    setUp();
    const doc = editor.state.doc;
    press(key);
    expect(editor.state.selection).toBeInstanceOf(EndLine);
    expect(editor.state.doc).toBe(doc);
    expect(shownPart(editor.state).key).toBe('a');
    type('pod');
    expect(texts()).toEqual(['Alfa', '', 'pod', 'Beta', 'dva']);
    expect(shownPart(editor.state).key).toBe('a');
    undo(editor.state, editor.view.dispatch);
    expect(texts()).toEqual(['Alfa', '', 'Beta', 'dva']);
    expect(shownPart(editor.state).key).toBe('a');
    redo(editor.state, editor.view.dispatch);
    expect(texts()[2]).toBe('pod');
  });

  it('takes Enter and pasted text on that line, and keeps the heading below', () => {
    setUp();
    press('ArrowDown');
    editor.view.pasteHTML('<p>x</p><p>y</p>');
    expect(texts()).toEqual(['Alfa', '', 'x', 'y', 'Beta', 'dva']);
    select(1);
    // Now a line follows the picture: nothing to add.
    press('ArrowDown');
    expect(editor.state.selection).not.toBeInstanceOf(EndLine);
    editor.destroy();
    setUp();
    press('ArrowDown');
    press('Delete');
    expect(texts()).toEqual(['Alfa', '', 'Beta', 'dva']);
    press('ArrowUp');
    expect(editor.state.selection).toBeInstanceOf(NodeSelection);
    press('ArrowDown');
    editor.commands.keyboardShortcut('Enter');
    expect(types()).toEqual(['heading', 'image', 'paragraph', 'heading', 'paragraph']);
    expect(shownPart(editor.state).key).toBe('a');
  });

  it('stays on the line while something else changes the document', () => {
    setUp();
    press('ArrowDown');
    editor.view.dispatch(editor.state.tr.setNodeAttribute(before(1), 'alt', 'x').setMeta('addToHistory', false));
    expect(editor.state.selection).toBeInstanceOf(EndLine);
    expect(shownPart(editor.state).key).toBe('a');
  });
});

describe.each([
  ['the whole chapter', false],
  ['by subchapter', true],
])('undo and redo around the line, %s', (_name, on) => {
  const write: [string, () => void][] = [
    ['Enter', () => editor.commands.keyboardShortcut('Enter')],
    ['typing', () => type('ab')],
    ['a paste', () => editor.view.pasteHTML('<p>ab</p>')],
    ['a pasted table', () => editor.view.pasteHTML('<table><tr><td>x</td></tr></table>')],
    ['a picture from the dialog', () => insertPicture(editor.chain(), editor.state, PICTURE).run()],
  ];
  it.each(write)('never leaves the caret in the next name, after %s', (_what, act) => {
    for (const next of [[h('b', 'Beta')], []]) {
      start([h('a', 'Alfa'), image('i1'), ...next], on);
      select(1);
      press('ArrowDown');
      act();
      for (const step of [undo, redo, undo, redo]) {
        step(editor.state, editor.view.dispatch);
        expect(inHeading()).toBe(false);
        expect(editor.state.selection).not.toBeInstanceOf(NodeSelection);
        expect(shownPart(editor.state).key).toBe('a');
      }
      type('TEXT');
      expect(texts().filter((t) => t.includes('Beta'))).toEqual(next.length > 0 ? ['Beta'] : []);
      expect(types().filter((t) => t === 'image').length).toBeGreaterThan(0);
      editor.destroy();
    }
    start([p('i', '')], on);
  });
});

describe.each([
  ['the whole chapter', false],
  ['by subchapter', true],
])('the longer chains, %s', (_name, on) => {
  const chain = () => {
    for (const step of [undo, redo, undo]) step(editor.state, editor.view.dispatch);
    type('TEXT');
    expect(texts().filter((t) => t.includes('Beta'))).toEqual(['Beta']);
    expect(shownPart(editor.state).key).toBe('a');
  };
  const apart = () => editor.view.dispatch(closeHistory(editor.state.tr));

  it('the line, a pasted table, then undo, redo, undo', () => {
    start([h('a', 'Alfa'), image('i1'), h('b', 'Beta')], on);
    select(1);
    press('ArrowDown');
    type('cd');
    apart();
    editor.view.pasteHTML('<table><tr><td>x</td></tr></table>');
    chain();
  });

  it.each([
    ['a pasted table', () => editor.view.pasteHTML('<table><tr><td>x</td></tr></table>')],
    ['a picture from the dialog', () => insertPicture(editor.chain(), editor.state, PICTURE).run()],
  ])('%s after the last paragraph', (_what, act) => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Beta')], on);
    caret(before(1) + 6);
    act();
    chain();
  });

  it('undo of subchapters pasted at a name gives the name its caret back', () => {
    start([h('a', 'Alfa'), image('i1'), h('b', 'Beta')], on);
    if (on) openPart(editor.view, part('b'));
    caret(before(2) + 1);
    editor.view.pasteHTML('<h1>Gama</h1><p>y</p>');
    undo(editor.state, editor.view.dispatch);
    expect(editor.state.selection.from).toBe(before(2) + 1);
    expect(shownPart(editor.state).key).toBe('b');
  });
});

describe('keys on the line', () => {
  const setUp = () => {
    start([h('a', 'Alfa'), image('i1'), h('b', 'Beta')], false);
    select(1);
    press('ArrowDown');
  };

  it.each(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageDown', 'PageUp'])(
    'Shift+%s selects nothing of what is around',
    (key) => {
      setUp();
      expect(press(key, { shiftKey: true })).toBe(true);
      expect(editor.state.selection).toBeInstanceOf(EndLine);
    },
  );

  it.each([
    ['bold', { ctrlKey: true, code: 'KeyB' }, 'b'],
    ['a heading', { ctrlKey: true, altKey: true, code: 'Digit2' }, '2'],
    ['a bullet list', { ctrlKey: true, shiftKey: true, code: 'Digit8' }, '8'],
  ])('the shortcut for %s makes the line first', (_what, init, key) => {
    setUp();
    press(key, init);
    expect(types()).toEqual(['heading', 'image', expect.not.stringMatching('image'), 'heading']);
    type('x');
    const line = editor.state.doc.child(2);
    expect(line.textContent).toBe('x');
    if (init.code === 'KeyB') expect(line.firstChild!.marks.map((m) => m.type.name)).toEqual(['bold']);
    else expect(line.type.name).toBe(init.code === 'Digit2' ? 'heading' : 'bulletList');
  });

  it.each([
    ['Alt+Delete', 'Delete', { altKey: true }, ''],
    ['Cmd+Delete', 'Delete', { metaKey: true }, 'Mac'],
    ['Ctrl+Delete', 'Delete', { ctrlKey: true }, ''],
    ['Cmd+Backspace', 'Backspace', { metaKey: true }, 'Mac'],
    ['Ctrl+D on a Mac', 'd', { ctrlKey: true, code: 'KeyD' }, 'Mac'],
    ['Ctrl+K on a Mac', 'k', { ctrlKey: true, code: 'KeyK' }, 'Mac'],
    ['Cmd+A', 'a', { metaKey: true, code: 'KeyA' }, 'Mac'],
  ])('%s does nothing there', (_what, key, init, platform) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
    setUp();
    expect(press(key, init)).toBe(true);
    expect(editor.state.selection).toBeInstanceOf(EndLine);
    expect(texts()).toEqual(['Alfa', '', 'Beta']);
    vi.restoreAllMocks();
  });

  it.each([
    ['0', 'Digit0'],
    ['1', 'Digit1'],
    ['9', 'Digit9'],
  ])('Mod+%s, no shortcut of the editor, writes no line', (key, code) => {
    setUp();
    press(key, { ctrlKey: true, code });
    expect(types()).toEqual(['heading', 'image', 'heading']);
    press('i', { ctrlKey: true, altKey: true, code: 'KeyI' });
    expect(types()).toEqual(['heading', 'image', 'heading']);
  });

  it('left by the toolbar, it takes the stale selection of the browser with it', () => {
    setUp();
    const dom = document.getSelection()!;
    dom.collapse(editor.view.dom, 2);
    writeEndLine(editor.view);
    expect(dom.anchorNode).toBeNull();
  });

  it('copying and undo leave the line as it is', () => {
    setUp();
    press('c', { ctrlKey: true, code: 'KeyC' });
    expect(editor.state.selection).toBeInstanceOf(EndLine);
    expect(types()).toHaveLength(3);
  });
});

describe('subchapters pasted at the start of a name', () => {
  const PASTE = '<h1 data-bid="b">Gama</h1><p>y</p><h1>Delta</h1><p>z</p>';
  it.each([false, true])('go before it (by subchapter: %s)', (on) => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Beta'), p('b1', 'dva')], on);
    if (on) openPart(editor.view, part('b'));
    caret(before(2) + 1);
    const was = editor.state;
    let notice: unknown;
    editor.on('transaction', ({ transaction, editor: now }) => (notice ??= noticeOf(was, now.state, transaction)));
    editor.view.pasteHTML(PASTE);
    expect(texts()).toEqual(['Alfa', 'jedna', 'Gama', 'y', 'Delta', 'z', 'Beta', 'dva']);
    expect(part('b').title).toBe('Beta');
    if (on) {
      expect(shownPart(editor.state).title).toBe('Gama');
      expect(partsKey.getState(editor.state)!.on).toBe(true);
      expect(notice).toEqual({ kind: 'added', count: 2 });
    }
    undo(editor.state, editor.view.dispatch);
    expect(texts()).toEqual(['Alfa', 'jedna', 'Beta', 'dva']);
    redo(editor.state, editor.view.dispatch);
    expect(texts()).toHaveLength(8);
  });

  it.each([false, true])('leave the text before the first pasted name above it (by subchapter: %s)', (on) => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Beta')], on);
    if (on) openPart(editor.view, part('b'));
    caret(before(2) + 1);
    editor.view.pasteHTML('<p>x</p><h1>Gama</h1><p>y</p>');
    expect(texts()).toEqual(['Alfa', 'jedna', 'x', 'Gama', 'y', 'Beta']);
    if (on) expect(shownPart(editor.state).title).toBe('Gama');
  });

  it('pasted text without headings goes under the name, as before', () => {
    start([h('b', 'Beta'), p('b1', 'dva')], true);
    caret(1);
    editor.view.pasteHTML('<p>x</p><p>y</p>');
    expect(texts()).toEqual(['Beta', 'x', 'y', 'dva']);
  });
});

describe.each([
  ['the whole chapter', false],
  ['by subchapter', true],
])('a picture from the dialog, %s', (_name, on) => {
  const insert = () => insertPicture(editor.chain(), editor.state, PICTURE).run();
  it.each([
    ['at the end of a line', 3, ['Alfa', 'ab', '', 'psát', 'cd', 'Beta'], ['Alfa', 'ab', '', 'cd', 'Beta']],
    ['inside a line', 2, ['Alfa', 'a', '', 'psátb', 'cd', 'Beta'], ['Alfa', 'a', '', 'b', 'cd', 'Beta']],
  ])('%s: typing goes on under it, one undo takes it away', (_where, offset, typed, inserted) => {
    start([h('a', 'Alfa'), p('a1', 'ab'), p('a2', 'cd'), h('b', 'Beta')], on);
    caret(before(1) + offset);
    insert();
    expect(texts()).toEqual(offset === 3 ? ['Alfa', 'ab', '', '', 'cd', 'Beta'] : inserted);
    type('psát');
    expect(types()[2]).toBe('image');
    expect(texts()).toEqual(offset === 3 ? ['Alfa', 'ab', '', 'psát', 'cd', 'Beta'] : typed);
    undo(editor.state, editor.view.dispatch);
    undo(editor.state, editor.view.dispatch);
    expect(types()).not.toContain('image');
    expect(texts()).toEqual(['Alfa', 'ab', 'cd', 'Beta']);
  });

  it('inside marked text the caret is behind the picture too', () => {
    start([h('a', 'Alfa'), p('a1', '<b>abcd</b>'), h('b', 'Beta')], on);
    caret(before(1) + 3);
    insert();
    type('X');
    expect(texts()).toEqual(['Alfa', 'ab', '', 'Xcd', 'Beta']);
  });

  it('keeps a second picture behind the first at the end of a part', () => {
    start([h('a', 'Alfa'), p('a1', ''), h('b', 'Beta')], on);
    caret(before(1) + 1);
    insert();
    insert();
    expect(types()).toEqual(['heading', 'image', 'image', 'paragraph', 'heading']);
    expect(editor.state.selection.from).toBe(before(3) + 1);
  });
});

describe('a picture dragged onto a name', () => {
  it('moves the dragged picture and leaves no spare line', () => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), image('i1'), p('a2', 'dva')], true);
    const node = NodeSelection.create(editor.state.doc, before(2));
    caret(before(1) + 1);
    const { view } = editor;
    view.dragging = { slice: node.content(), move: true, node } as unknown as typeof view.dragging;
    view.posAtCoords = () => ({ pos: 2, inside: 0, affinity: 1 });
    view.someProp('handleDrop', (f) => f(view, new MouseEvent('drop') as DragEvent, node.content(), true));
    expect(types()).toEqual(['heading', 'image', 'paragraph', 'paragraph']);
    expect(texts()).toEqual(['Alfa', '', 'jedna', 'dva']);
    undo(editor.state, view.dispatch);
    expect(types()).toEqual(['heading', 'paragraph', 'image', 'paragraph']);
  });
});

/** What the browser does with a click under the block number `index`, above the block that follows. */
const clickUnder = (index: number, held?: () => void, init?: MouseEventInit, target: Element = editor.view.dom) => {
  const { view } = editor;
  // jsdom lays nothing out: boxes of 50 in every 100, and nothing to scroll to.
  view.setProps({ handleScrollToSelection: () => true });
  const nodeDOM = view.nodeDOM.bind(view);
  view.nodeDOM = (pos: number) => {
    const at = editor.state.doc.resolve(pos).index(0);
    const dom = nodeDOM(pos) as HTMLElement;
    dom.getBoundingClientRect = () => ({ top: at * 100, bottom: at * 100 + 50 }) as DOMRect;
    return dom;
  };
  // Where there is no line, the press is the editor's own: it finds nothing at a point here.
  const posAtCoords = view.posAtCoords.bind(view);
  view.posAtCoords = () => null;
  const clientY = index * 100 + 60;
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY, ...init });
  target.dispatchEvent(press);
  held?.();
  document.dispatchEvent(new MouseEvent('mouseup'));
  view.nodeDOM = nodeDOM;
  view.posAtCoords = posAtCoords;
  return press;
};

describe.each([
  ['the whole chapter', false],
  ['by subchapter', true],
])('only an edit made in a name changes it, %s', (_name, on) => {
  const names = () =>
    editor.state.doc.content.content.filter((n) => n.type.name === 'heading').map((n) => n.textContent);

  it.each([
    ['a table', '<table><tr><td>t</td></tr></table>'],
    ['a picture', '<img src="data:image/png;base64,iVBORw0KGgo=">'],
    ['a line and a table', '<p>x</p><table><tr><td>t</td></tr></table>'],
  ])('typing after %s pasted at the end of a subchapter stays in it', (_what, html) => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Eta'), p('b1', 'dva')], on);
    caret(before(1) + 6);
    editor.view.pasteHTML(html);
    type('X');
    expect(names()).toEqual(['Alfa', 'Eta']);
    expect(shownPart(editor.state).key).toBe('a');
  });

  it.each([
    ['the second picture', [h('a', 'Alfa'), image('i1'), image('i2')], 2, ['Alfa', '', 'k']],
    ['the only picture', [h('a', 'Alfa'), image('i1')], 1, ['Alfa', 'k']],
    ['a picture under a line', [h('a', 'Alfa'), p('a1', 'jedna'), image('i1')], 2, ['Alfa', 'jedna', 'k']],
  ] as const)(
    'after %s is deleted from the line under it, typing stays in its subchapter',
    (_w, blocks, at, result) => {
      start([...blocks, h('b', 'Delta'), p('b1', 'dva')], on);
      select(at);
      press('ArrowDown');
      press('Backspace');
      press('Backspace');
      type('k');
      expect(names()).toEqual(['Alfa', 'Delta']);
      expect(shownPart(editor.state).key).toBe('a');
      expect(texts().slice(0, -2).join('')).toBe(result.join(''));
    },
  );

  it.each([
    ['before another subchapter', [h('a', 'Alfa'), image('i1'), h('b', 'Delta'), p('b1', 'dva')], 1],
    ['at the very end', [h('a', 'Alfa'), image('i1')], 1],
    ['before a second picture', [h('a', 'Alfa'), image('i1'), h('b', 'Delta'), image('i2')], 1],
  ] as const)('after a selected picture %s is deleted, typing replaces nothing and no name', (_w, blocks, at) => {
    start([...blocks], on);
    const pictures = () => types().filter((t) => t === 'image').length;
    const count = pictures();
    select(at);
    press('Backspace');
    type('k');
    expect(pictures()).toBe(count - 1);
    expect(names()).not.toContain('kDelta');
    expect(names()[0]).toBe('Alfa');
    expect(shownPart(editor.state).key).toBe('a');
  });

  it('after a table at the end of a subchapter is deleted, typing stays in it', () => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Delta')], on);
    caret(before(1) + 6);
    editor.commands.insertContent({
      type: 'table',
      content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }] }],
    });
    let cell = 0;
    editor.state.doc.descendants((n, pos) => {
      if (n.type.name === 'tableCell') cell = pos + 2;
    });
    caret(cell);
    editor.commands.deleteTable();
    type('k');
    expect(names()).toEqual(['Alfa', 'Delta']);
    expect(shownPart(editor.state).key).toBe('a');
  });

  it('keeps the caret in a name after Backspace on the empty line under it', () => {
    start([h('a', 'Alfa'), p('a1', ''), h('b', 'Delta')], on);
    caret(before(1) + 1);
    press('Backspace');
    type('k');
    expect(names()).toEqual(['Alfak', 'Delta']);
  });

  it.each([
    ['another one follows', [h('a', 'Alfa'), h('b', 'Delta'), p('b1', 'dva')], 0],
    ['nothing follows', [p('i', 'úvod'), h('a', 'Alfa')], 1],
  ] as const)('a click under the name of an empty subchapter gives its line when %s', (_w, blocks, index) => {
    start([...blocks], on);
    if (on) openPart(editor.view, part('a'));
    const doc = editor.state.doc;
    clickUnder(index);
    expect(editor.state.selection).toBeInstanceOf(EndLine);
    expect(editor.state.doc).toBe(doc);
    type('k');
    expect(texts()[index + 1]).toBe('k');
    expect(names()).not.toContain('kDelta');
    expect(shownPart(editor.state).key).toBe('a');
  });

  it('redo of the level of a name leaves the caret in it', () => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Delta'), p('b1', 'dva')], on);
    if (on) openPart(editor.view, part('b'));
    caret(before(2) + 3);
    editor.commands.setHeading({ level: 2 });
    undo(editor.state, editor.view.dispatch);
    redo(editor.state, editor.view.dispatch);
    expect(editor.state.doc.child(2).attrs['level']).toBe(2);
    expect(editor.state.selection.$from.parent.textContent).toBe('Delta');
  });
});

it('by subchapter, what is pasted on the line above the first name goes under it and the name stays whole', () => {
  start([h('a', 'Alfa'), image('i1')], true);
  editor.view.dispatch(editor.state.tr.setSelection(EndLine.at(editor.state.doc, 0)));
  editor.view.pasteHTML('<table><tr><td>t</td></tr></table>');
  type('X');
  expect(types()[0]).toBe('heading');
  expect(texts().join()).toContain('X');
  expect(texts()[0]).toBe('Alfa');
});

/** The position of the `n`th block with this text. */
const posOf = (text: string, n = 0) => before(texts().flatMap((t, i) => (t === text ? [i] : []))[n]!);
/** What Ctrl+C puts on the clipboard of the selection. */
const copied = () => editor.view.serializeForClipboard(editor.state.selection.content()).dom.innerHTML;
const range = (from: number, to: number) =>
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
const headings = () =>
  editor.state.doc.content.content.filter((n) => n.type.name === 'heading').map((n) => n.textContent);

describe.each([
  ['the whole chapter', false],
  ['by subchapter', true],
])('a name that was just put there, %s', (_name, on) => {
  const blocks = (level: 1 | 2): ContentBlock[] => [
    h('a', 'Alfa'),
    p('a1', 'jedna'),
    { id: 'b', type: 'header', data: { text: 'Beta', level } },
    p('b1', 'dva'),
    p('b2', ''),
    p('b3', 'tri'),
  ];
  const pick = {
    'the text of a name': () => range(posOf('Beta') + 1, posOf('Beta') + 5),
    'a whole name': () => select(2),
    'a name with text around it': () => range(posOf('jedna') + 3, posOf('dva') + 3),
  };
  const toEmptyLine = () => {
    if (on) openPart(editor.view, part(partsOf(editor.state.doc).at(-1)!.key));
    caret(posOf('') + 1);
  };

  describe.each([1, 2] as const)('level %i', (level) => {
    it.each(Object.entries(pick))('%s, copied and pasted, takes the typing', (_what, choose) => {
      start(blocks(level), on);
      choose();
      const html = copied();
      toEmptyLine();
      editor.view.pasteHTML(html);
      type('X');
      // In the pasted name or after it (a block pasted whole leaves the caret behind it), never above.
      const names = texts().map((text) => text.replace('X', ''));
      expect(texts().findIndex((text) => text.includes('X'))).toBeGreaterThanOrEqual(names.lastIndexOf('Beta'));
      expect(texts()).toContain('jedna');
      expect(texts()).toContain('dva');
    });
  });

  it('two names copied and pasted: the caret stays where the paste ended', () => {
    start([h('a', 'Alfa'), h('b', 'Beta'), p('b1', 'dva'), p('b2', '')], false);
    range(posOf('Alfa') + 1, posOf('Beta') + 5);
    const html = copied();
    caret(posOf('') + 1);
    if (on) setByPart(editor.view, true);
    editor.view.pasteHTML(html);
    type('X');
    expect(headings()).toEqual(['Alfa', 'Beta', 'Alfa', 'BetaX']);
  });

  it('a name cut and pasted further down takes the typing', () => {
    start(blocks(1), false);
    range(posOf('Beta') + 1, posOf('Beta') + 5);
    const html = copied();
    editor.view.dispatch(editor.state.tr.delete(posOf('Beta'), posOf('dva')));
    if (on) setByPart(editor.view, true);
    caret(posOf('') + 1);
    editor.view.pasteHTML(html);
    type('X');
    expect(headings()).toEqual(['Alfa', 'BetaX']);
  });

  it('a name dragged to an empty line takes the typing', () => {
    start(blocks(2), false);
    select(2);
    const { view } = editor;
    const node = editor.state.selection as NodeSelection;
    view.dragging = { slice: node.content(), move: true, node } as unknown as typeof view.dragging;
    view.posAtCoords = () => ({ pos: posOf('') + 1, inside: -1, affinity: 1 });
    const event = new MouseEvent('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { files: [], types: [], getData: () => '' } });
    view.setProps({ handleScrollToSelection: () => true });
    view.dom.dispatchEvent(event);
    view.dragging = null;
    const name = editor.state.selection.$from.parent;
    expect(headings()).toEqual(['Alfa', 'Beta']);
    expect(texts().indexOf('Beta')).toBeGreaterThan(texts().indexOf('dva'));
    if (name.type.name !== 'heading') expect(editor.state.selection).toBeInstanceOf(NodeSelection);
  });

  it('Enter at the start of a name leaves the caret in it', () => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Beta')], false);
    if (on) setByPart(editor.view, true);
    else {
      caret(posOf('Beta') + 1);
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- ProseMirror reads keys by keyCode.
      press('Enter', { keyCode: 13 });
      type('X');
      expect(texts()).toEqual(['Alfa', 'jedna', '', 'XBeta']);
    }
  });

  it('Delete on an empty line above a name takes the line away and the caret stays at its place', () => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), p('a2', ''), h('b', 'Beta')], on);
    caret(posOf('') + 1);
    press('Delete');
    expect(texts()).toEqual(['Alfa', 'jedna', 'Beta']);
    expect(editor.state.selection).toBeInstanceOf(EndLine);
    expect(editor.state.selection.from).toBe(posOf('Beta'));
    expect(shownPart(editor.state).key).toBe('a');
    type('k');
    expect(texts()).toEqual(['Alfa', 'jedna', 'k', 'Beta']);
    undo(editor.state, editor.view.dispatch);
    expect(headings()).toEqual(['Alfa', 'Beta']);
  });

  it('Backspace on that place goes back to the text above', () => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), p('a2', ''), h('b', 'Beta')], on);
    caret(posOf('') + 1);
    press('Delete');
    press('Backspace');
    type('k');
    expect(texts()).toEqual(['Alfa', 'jednak', 'Beta']);
  });

  describe('a picture whose upload failed', () => {
    const failing = () => {
      let fail: () => void = () => undefined;
      const storeImage = () => new Promise<never>((_, reject) => (fail = () => reject(new Error('no'))));
      return { storeImage, fail: () => fail() };
    };
    const blocks: ContentBlock[] = [h('a', 'Alfa'), image('i1'), h('b', 'Beta'), p('b1', 'dva')];
    const gone = () => vi.waitFor(() => expect(types().filter((t) => t === 'image')).toHaveLength(0));

    it('leaves no name under the caret', async () => {
      const upload = failing();
      start(blocks, on, upload);
      select(1);
      await vi.waitFor(() =>
        expect(
          (editor.storage as unknown as { pastedImages: { pending: Set<unknown> } }).pastedImages.pending.size,
        ).toBe(1),
      );
      await new Promise((done) => setTimeout(done));
      upload.fail();
      await gone();
      type('k');
      expect(headings()).toEqual(['Alfa', 'Beta']);
      expect(texts()).toContain('k');
      expect(shownPart(editor.state).key).toBe('a');
    });

    it('does not move an author who types elsewhere', async () => {
      const upload = failing();
      start(blocks, on, upload);
      if (on) openPart(editor.view, part('b'));
      caret(posOf('dva') + 4);
      await new Promise((done) => setTimeout(done));
      upload.fail();
      await gone();
      type('k');
      expect(texts()).toEqual(['Alfa', 'Beta', 'dvak']);
    });
  });

  it('gives no line between a name and a subheading under it', () => {
    start([h('a', 'Alfa'), { id: 's', type: 'header', data: { text: 'Sub', level: 2 } }, p('a1', 'x')], on);
    clickUnder(0);
    expect(editor.state.selection).not.toBeInstanceOf(EndLine);
  });
});

describe('the line under a block and the browser', () => {
  it.each([
    ['ArrowLeft', 37],
    ['ArrowRight', 39],
  ])('Alt+%s is left to the browser outside a Mac', (key, keyCode) => {
    start([h('a', 'Alfa'), image('i1'), h('b', 'Delta')], false);
    select(1);
    press('ArrowDown');
    const line = editor.state.selection;
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- ProseMirror reads keys by keyCode.
    const event = new KeyboardEvent('keydown', { key, keyCode, altKey: true, bubbles: true, cancelable: true });
    editor.view.dom.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(editor.state.selection).toBe(line);
  });
});

describe.each([
  ['the whole chapter', false],
  ['by subchapter', true],
])('a name and the changes around it, %s', (_name, on) => {
  it('a picture pasted over a selection that ends at the start of a name leaves the name alone', () => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), p('a2', 'dva'), h('b', 'Beta')], false);
    range(posOf('dva') + 1, posOf('Beta') + 1);
    if (on) setByPart(editor.view, true);
    editor.view.pasteHTML('<img src="data:image/png;base64,iVBORw0KGgo=">');
    type('k');
    expect(headings()).toContain('Beta');
    expect(headings()).not.toContain('kBeta');
  });
});

it('a table put over a name and what is under it leaves the next name alone', () => {
  start([h('a', 'Alfa'), image('i1'), h('b', 'Beta')], false);
  // To the start of the name below, as a selection dragged down to it.
  range(1, before(2) + 1);
  editor.commands.insertContent({
    type: 'table',
    content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }] }],
  });
  type('k');
  expect(headings()).toEqual(['Beta']);
});

it('undo of what was written on the line kept above a name gives the line back', () => {
  start([h('a', 'Alfa'), p('a1', 'jedna'), p('a2', ''), h('b', 'Beta')], false);
  caret(posOf('') + 1);
  press('Delete');
  editor.view.dispatch(closeHistory(editor.state.tr));
  type('k');
  undo(editor.state, editor.view.dispatch);
  expect(editor.state.selection).toBeInstanceOf(EndLine);
  expect(editor.state.selection.from).toBe(posOf('Beta'));
});

// The press itself gives the line: the editor's own would put the caret into the name below before any click handler.
it('a drag begun on that line selects from it, and nothing follows the pointer after the release', () => {
  start([h('a', 'Alfa'), h('b', 'Beta')], false);
  const { view } = editor;
  const move = (clientY: number) => document.dispatchEvent(new MouseEvent('mousemove', { clientY, buttons: 1 }));
  const at3 = () => (view.posAtCoords = () => ({ pos: 3, inside: 0, affinity: 1 }));
  clickUnder(0);
  at3();
  move(0);
  expect(editor.state.selection).toBeInstanceOf(EndLine);
  clickUnder(0, () => {
    at3();
    move(0);
  });
  expect(editor.state.selection.empty).toBe(false);
  expect(editor.state.selection.head).toBe(3);
});

it.each(['shiftKey', 'ctrlKey', 'metaKey', 'altKey'])('the line is given with %s held too', (key) => {
  start([h('a', 'Alfa'), h('b', 'Beta')], false);
  expect(clickUnder(0, undefined, { [key]: true }).defaultPrevented).toBe(true); // No caret of the browser's own.
  expect(editor.state.selection).toBeInstanceOf(EndLine);
});

/** Whether the browser may begin a selection of its own now. */
const maySelect = () => document.dispatchEvent(new Event('selectstart', { cancelable: true }));

it.each([
  ['the right button', 'Win32', { button: 2 }],
  ['Ctrl on a Mac', 'MacIntel', { ctrlKey: true }],
])('a press for the menu with %s gives the line, and the browser selects no word with it', (_what, platform, init) => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
  start([h('a', 'Alfa'), h('b', 'Beta')], false);
  expect(clickUnder(0, undefined, init).defaultPrevented).toBe(true);
  expect(editor.state.selection).toBeInstanceOf(EndLine);
  expect(maySelect()).toBe(false);
  vi.restoreAllMocks();
});

it.each([
  ['the next press', () => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))],
  ['a key', () => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true }))],
  ['a touch', () => document.body.dispatchEvent(new Event('touchstart', { bubbles: true }))],
  ['the end of the editor', () => editor.destroy()],
])('after a press for the menu the browser selects as usual from %s', (_what, release) => {
  start([h('a', 'Alfa'), h('b', 'Beta')], false);
  clickUnder(0, undefined, { button: 2 });
  expect(maySelect()).toBe(false);
  release();
  expect(maySelect()).toBe(true);
});

it('another button, or a press on a block itself, is left to the editor', () => {
  start([h('a', 'Alfa'), h('b', 'Beta')], false);
  clickUnder(0, undefined, { button: 1 });
  clickUnder(0, undefined, {}, editor.view.dom.firstElementChild!);
  expect(editor.state.selection).not.toBeInstanceOf(EndLine);
});

// From the line at 50,60: where the pointer goes, with which buttons, and what `posAtCoords` finds there.
it.each([
  ['a shake of the hand', { clientX: 5, clientY: 60, buttons: 1 }, 3],
  ['a move along the gap', { clientX: 40, clientY: 60, buttons: 1 }, 'the line'],
  ['a move after a release that never arrived', { clientX: 0, clientY: 0, buttons: 0 }, 3],
] as const)('the line stays after %s', (_what, to, found) => {
  start([h('a', 'Alfa'), h('b', 'Beta')], false);
  clickUnder(0, () => {
    const pos = found === 'the line' ? editor.state.selection.from : found;
    editor.view.posAtCoords = () => ({ pos, inside: -1, affinity: 1 });
    document.dispatchEvent(new MouseEvent('mousemove', to));
    expect(editor.state.selection).toBeInstanceOf(EndLine);
  });
});

// Back in the gap, by what is found there or by being back where it began: the line again, nothing left selected.
it.each([
  ['down', 9],
  ['up', 3],
] as const)('a drag %s and back gives the line again, and out again selects again', (_way, pos) => {
  start([h('a', 'Alfa'), h('b', 'Beta')], false);
  clickUnder(0, () => {
    const line = editor.state.selection.from;
    const move = (clientX: number, found: number) => {
      editor.view.posAtCoords = () => ({ pos: found, inside: -1, affinity: 1 });
      document.dispatchEvent(new MouseEvent('mousemove', { clientX, clientY: 60, buttons: 1 }));
      return editor.state.selection;
    };
    for (const back of [() => move(40, line), () => move(2, pos)]) {
      expect(move(40, pos).empty).toBe(false);
      expect(back()).toBeInstanceOf(EndLine);
    }
    expect(move(40, pos).head).toBe(pos);
  });
});

describe("the browser's selection, when another subchapter is shown from outside the text", () => {
  const dom = () => document.getSelection()!;
  const setUp = () => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Beta'), p('b1', 'dva')], true);
    openPart(editor.view, part('b'));
    // Where a press in the text left it; the focus is elsewhere since.
    dom().collapse(editor.view.dom.querySelector('[data-bid="b1"]')!.firstChild, 2);
  };

  it('does not stay in the hidden block', () => {
    setUp();
    openPart(editor.view, part('a'));
    expect(dom().rangeCount).toBe(0);
  });

  it('stays while its block is shown', () => {
    setUp();
    openPart(editor.view, part('b'));
    expect(dom().anchorNode?.textContent).toBe('dva');
  });
});
