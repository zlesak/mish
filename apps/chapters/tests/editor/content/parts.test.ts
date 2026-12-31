// @vitest-environment jsdom
// Editing by subchapter (CH-060), the document side: which blocks are a part, what is hidden, and what a change may
// reach, on the editor the teachers get (createEditor.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { redo, undo } from '@tiptap/pm/history';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import type { ChapterContent, ContentBlock } from '@mish/content';
import { createChapterEditor, type ChapterEditorOptions } from '../../../src/editor/content/createEditor';
import {
  addIntro,
  addPart,
  deletePart,
  hasContent,
  insertBlock,
  movePart,
  noticeOf,
  openPart,
  partsKey,
  partsOf,
  setByPart,
  shownPart,
} from '../../../src/editor/content/parts';

const p = (id: string, text: string): ContentBlock => ({ id, type: 'paragraph', data: { text } });
const h = (id: string, text: string, level: 1 | 2 = 1): ContentBlock => ({
  id,
  type: 'header',
  data: { text, level },
});
const image = (id: string): ContentBlock => ({
  id,
  type: 'image',
  data: { file: { url: '' }, alt: 'obr', caption: '' },
});
const BLOCKS = [
  p('i', 'Úvod'),
  h('a', 'Alfa'),
  p('a1', 'první'),
  h('a2', 'Nižší', 2),
  h('b', 'Beta'),
  p('b1', 'druhý'),
];

// jsdom has no clipboard events (pasteHTML makes one).
globalThis.ClipboardEvent ??= class extends Event {} as unknown as typeof ClipboardEvent;

let editor: Editor;
afterEach(() => editor.destroy());

function start(
  blocks: ContentBlock[] = BLOCKS,
  on = true,
  onPartsRefused?: () => void,
  extra: Partial<ChapterEditorOptions> = {},
) {
  editor = createChapterEditor({
    element: document.body.appendChild(document.createElement('div')),
    content: { blocks } as ChapterContent,
    label: 'Obsah',
    captionLabels: { table: 'Tabulka', quote: 'Citát' },
    onAreaLinkRequest: () => undefined,
    ...(onPartsRefused ? { onPartsRefused } : {}),
    ...extra,
  });
  if (on) setByPart(editor.view, true);
  return editor;
}

/** The text of the blocks in sight. */
const shown = () =>
  [...editor.view.dom.children].filter((el) => !el.hasAttribute('hidden')).map((el) => el.textContent);
const texts = () => editor.state.doc.content.content.map((node) => node.textContent);
const part = (key: string) => partsOf(editor.state.doc).find((x) => x.key === key)!;
const go = (key: string) => openPart(editor.view, part(key));
/** A position inside the first text with `text`. */
function at(text: string) {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isText && node.text!.includes(text)) found = pos + node.text!.indexOf(text);
  });
  return found;
}
const caret = (pos: number) =>
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)));
const keydown = (key: string, init: KeyboardEventInit = {}) =>
  editor.view.someProp('handleKeyDown', (f) => f(editor.view, new KeyboardEvent('keydown', { key, ...init })));

describe('parts of a document', () => {
  it('has an introduction and one part per level-1 heading', () => {
    start();
    expect(partsOf(editor.state.doc).map((x) => [x.key, x.title])).toEqual([
      ['', ''],
      ['a', 'Alfa'],
      ['b', 'Beta'],
    ]);
  });

  it('has no introduction where the document starts with a heading', () => {
    start([h('a', 'Alfa'), p('a1', 'x')]);
    expect(partsOf(editor.state.doc).map((x) => x.key)).toEqual(['a']);
  });

  it('is one introduction without headings', () => {
    start([p('i', 'jen text')]);
    expect(partsOf(editor.state.doc).map((x) => x.key)).toEqual(['']);
    expect(shown()).toEqual(['jen text']);
  });
});

describe('the shown part', () => {
  it('hides the rest, out of the accessibility tree and findable by the browser', () => {
    start();
    expect(shown()).toEqual(['Úvod']);
    go('a');
    expect(shown()).toEqual(['Alfa', 'první', 'Nižší']);
    const hidden = editor.view.dom.querySelector('[data-bid="b1"]')!;
    expect(hidden.getAttribute('hidden')).toBe('until-found');
    expect(hidden.getAttribute('aria-hidden')).toBe('true');
    setByPart(editor.view, false);
    expect(editor.view.dom.querySelector('[hidden]')).toBeNull();
  });

  it('opens with what the browser search finds', () => {
    start();
    editor.view.dom.querySelector('[data-bid="b1"]')!.dispatchEvent(new Event('beforematch', { bubbles: true }));
    expect(shownPart(editor.state).key).toBe('b');
  });

  it('keeps the caret and the selection inside', () => {
    start();
    go('a');
    caret(at('druhý'));
    expect(shownPart(editor.state).key).toBe('a');
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at('první'), at('druhý'))),
    );
    expect(editor.state.selection.to).toBeLessThanOrEqual(part('a').to);
    expect(editor.state.selection.from).toBe(at('první'));
  });

  it('lets no edit reach past its edges', () => {
    start();
    go('b');
    caret(at('Beta'));
    keydown('Backspace');
    go('a');
    caret(at('Nižší') + 'Nižší'.length);
    keydown('Delete');
    expect(texts()).toEqual(['Úvod', 'Alfa', 'první', 'Nižší', 'Beta', 'druhý']);
  });

  it('takes an empty new subchapter away with Backspace', () => {
    start();
    go('b');
    addPart(editor.view);
    expect(partsOf(editor.state.doc)).toHaveLength(4);
    keydown('Backspace');
    expect(partsOf(editor.state.doc)).toHaveLength(3);
  });

  it('selects all under its heading only, and typing over it keeps the subchapter', () => {
    start([h('a', 'Alfa'), image('i1'), p('a1', 'první'), image('i2'), h('b', 'Beta')]);
    caret(at('první'));
    keydown('a', { ctrlKey: true });
    expect([editor.state.selection.from, editor.state.selection.to]).toEqual([6, part('a').to]);
    editor.view.dispatch(editor.state.tr.insertText('nově'));
    expect(texts()).toEqual(['Alfa', 'nově', 'Beta']);
    expect(editor.state.doc.child(0).attrs['bid']).toBe('a');
  });

  it('leaves an empty line when all of it is deleted', () => {
    start();
    go('a');
    caret(at('první'));
    keydown('a', { ctrlKey: true });
    keydown('Backspace');
    expect(texts()).toEqual(['Úvod', 'Alfa', '', 'Beta', 'druhý']);
    expect(shownPart(editor.state).key).toBe('a');
  });

  it('selects the name of a subchapter while the caret is in it', () => {
    start();
    go('a');
    caret(at('Alfa') + 1);
    keydown('a', { ctrlKey: true });
    const { from, to } = editor.state.selection;
    expect(editor.state.doc.textBetween(from, to)).toBe('Alfa');
  });

  it('starts a new subchapter from a heading typed inside one', () => {
    start();
    go('a');
    caret(at('první'));
    const before = editor.state;
    let notice: unknown;
    editor.on('transaction', ({ transaction, editor: now }) => (notice ??= noticeOf(before, now.state, transaction)));
    editor.commands.setHeading({ level: 1 });
    expect(shown()).toEqual(['první', 'Nižší']);
    expect(notice).toEqual({ kind: 'added', count: 1 });
  });

  it('creates the further subchapters of a paste with more headings', () => {
    start();
    go('b');
    editor.commands.focus(part('b').to - 1);
    const before = editor.state;
    let notice: unknown;
    editor.on('transaction', ({ transaction, editor: now }) => (notice ??= noticeOf(before, now.state, transaction)));
    editor.view.pasteHTML('<p>x</p><h1>Gama</h1><p>y</p><h1>Delta</h1><p>z</p>');
    expect(partsOf(editor.state.doc).map((x) => x.title)).toEqual(['', 'Alfa', 'Beta', 'Gama', 'Delta']);
    expect(shown()).toEqual(['Delta', 'z']);
    expect(notice).toEqual({ kind: 'added', count: 2 });
  });

  it('opens the subchapter an undo changes', () => {
    start();
    go('a');
    editor.commands.insertContentAt(at('první'), 'úplně ');
    go('b');
    const before = editor.state;
    let notice: unknown;
    editor.on('transaction', ({ transaction, editor: now }) => (notice ??= noticeOf(before, now.state, transaction)));
    undo(editor.state, editor.view.dispatch);
    expect(texts()[2]).toBe('první');
    expect(shownPart(editor.state).key).toBe('a');
    expect(notice).toEqual({ kind: 'opened', key: 'a' });
  });

  it('follows a selected picture at the end of a part', () => {
    start([h('a', 'Alfa'), image('i1'), h('b', 'Beta')]);
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, 6)));
    expect(shownPart(editor.state).key).toBe('a');
  });

  it('changes nothing of the content', () => {
    start(BLOCKS, false);
    const html = editor.getHTML();
    setByPart(editor.view, true);
    expect(editor.getHTML()).toBe(html);
    expect(partsKey.getState(editor.state)!.on).toBe(true);
  });
});

describe('the list', () => {
  it('moves a subchapter with its text and its id, as one undo step', () => {
    start();
    go('b');
    movePart(editor.view, 'b', -1);
    expect(texts()).toEqual(['Úvod', 'Beta', 'druhý', 'Alfa', 'první', 'Nižší']);
    expect(shown()).toEqual(['Beta', 'druhý']);
    movePart(editor.view, 'b', -1);
    expect(texts()[1]).toBe('Beta');
    movePart(editor.view, 'b', 1);
    expect(texts()).toEqual(['Úvod', 'Alfa', 'první', 'Nižší', 'Beta', 'druhý']);
    undo(editor.state, editor.view.dispatch);
    expect(texts()[1]).toBe('Beta');
    expect(part('b')).toBeDefined();
  });

  it('adds a subchapter after the shown one, with the caret in its name', () => {
    start();
    go('a');
    addPart(editor.view);
    expect(texts()).toEqual(['Úvod', 'Alfa', 'první', 'Nižší', '', '', 'Beta', 'druhý']);
    expect(editor.state.selection.$from.parent.type.name).toBe('heading');
    expect(shownPart(editor.state).key).not.toBe('a');
  });

  it('adds the first subchapter into an empty chapter without an empty introduction', () => {
    start([p('i', '')]);
    addPart(editor.view);
    expect(partsOf(editor.state.doc)).toHaveLength(1);
    expect(partsOf(editor.state.doc)[0]!.key).not.toBe('');
  });

  it('adds an introduction', () => {
    start([h('a', 'Alfa')]);
    addIntro(editor.view);
    expect(shownPart(editor.state).key).toBe('');
    expect(partsOf(editor.state.doc).map((x) => x.key)).toEqual(['', 'a']);
  });

  it('deletes a subchapter, shows the one before and brings it back with undo', () => {
    start();
    go('b');
    expect(hasContent(editor.state.doc, part('b'))).toBe(true);
    deletePart(editor.view, 'b');
    expect(shownPart(editor.state).key).toBe('a');
    undo(editor.state, editor.view.dispatch);
    expect(shownPart(editor.state).key).toBe('b');
    expect(texts()).toContain('druhý');
  });

  it('can delete the only subchapter', () => {
    start([h('a', 'Alfa')]);
    expect(hasContent(editor.state.doc, part('a'))).toBe(false);
    deletePart(editor.view, 'a');
    expect(texts()).toEqual(['']);
  });
});

describe('the one rule of an ordinary edit', () => {
  const TABLE = [
    {
      type: 'table',
      content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }] }],
    },
    { type: 'caption', attrs: { kind: 'table' } },
  ];
  const IMAGE = { type: 'image', attrs: { src: 'blob:x', imageId: 'a'.repeat(24), alt: 'o', caption: '' } };
  const types = () => editor.state.doc.content.content.map((node) => node.type.name);
  const under = () => editor.state.selection.$from.parent;
  const beta = () => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Beta'), p('b1', 'dva'), h('c', 'Gama')]);
    go('b');
  };
  const end = () => caret(at('dva') + 3);

  it.each([
    ['a table', TABLE],
    ['a picture', IMAGE],
  ])('keeps the view after %s added at the end, the caret on a line under it', (_name, content) => {
    beta();
    end();
    insertBlock(editor.chain(), editor.state, content).run();
    expect(shownPart(editor.state).key).toBe('b');
    // A table keeps the caret in its caption, a picture gets an empty line: either way a next line is at hand.
    if (under().type.name === 'caption') keydown('Enter');
    expect(shownPart(editor.state).key).toBe('b');
    expect(under().type.name).toBe('paragraph');
    expect(under().content.size).toBe(0);
    expect(editor.state.selection.to).toBe(part('b').to - 1);
    expect(part('c').title).toBe('Gama');
  });

  it('does the same for a pasted table, in one step back', () => {
    beta();
    end();
    editor.view.pasteHTML('<table><tr><td>x</td></tr></table>');
    expect(shownPart(editor.state).key).toBe('b');
    expect(part('c').title).toBe('Gama');
    undo(editor.state, editor.view.dispatch);
    expect(texts()).toEqual(['Alfa', 'jedna', 'Beta', 'dva', 'Gama']);
    redo(editor.state, editor.view.dispatch);
    expect(shownPart(editor.state).key).toBe('b');
  });

  it.each([
    ['start', 0],
    ['middle', 2],
    ['end', 4],
  ])('puts a block under the heading with the caret at its %s, the heading whole', (_name, offset) => {
    for (const content of [TABLE, IMAGE, { type: 'codeBlock' }]) {
      beta();
      caret(at('Beta') + offset);
      insertBlock(editor.chain(), editor.state, content).run();
      expect(texts().slice(0, 3)).toEqual(['Alfa', 'jedna', 'Beta']);
      expect(types()[3]).toBe(Array.isArray(content) ? 'table' : content.type);
      expect(shownPart(editor.state).key).toBe('b');
      editor.destroy();
    }
    beta();
  });

  it('puts pasted paragraphs under the heading', () => {
    beta();
    caret(at('Beta') + 2);
    editor.view.pasteHTML('<p>x</p><p>y</p>');
    expect(texts()).toEqual(['Alfa', 'jedna', 'Beta', 'x', 'y', 'dva', 'Gama']);
    expect(under().textContent).toBe('y');
  });

  it('opens a line under the heading for Enter at its start', () => {
    beta();
    caret(at('Beta'));
    keydown('Enter');
    expect(texts()).toEqual(['Alfa', 'jedna', 'Beta', '', 'dva', 'Gama']);
    expect(under().type.name).toBe('paragraph');
    expect(shownPart(editor.state).key).toBe('b');
  });

  it('collapses a selection that undo brings back over hidden parts, and takes what is typed', () => {
    start([h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Beta'), p('b1', 'dva'), h('c', 'Gama')], false);
    editor.commands.setTextSelection({ from: at('jedna') + 2, to: at('Gama') + 2 });
    editor.commands.deleteSelection();
    setByPart(editor.view, true);
    undo(editor.state, editor.view.dispatch);
    expect(editor.state.selection.empty).toBe(true);
    expect(shownPart(editor.state).key).toBe('a');
    editor.view.dispatch(editor.state.tr.insertText('!'));
    expect(texts()[1]).toBe('je!dna');
  });

  it('says so when an edit is refused', () => {
    const onPartsRefused = vi.fn();
    start([h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Beta')], true, onPartsRefused);
    go('b');
    caret(at('Beta'));
    keydown('Backspace');
    expect(texts()).toEqual(['Alfa', 'jedna', 'Beta']);
    expect(onPartsRefused).toHaveBeenCalled();
  });

  it('stays where it is while a pasted picture finishes its upload for another part', async () => {
    let stored: (value: unknown) => void = () => undefined;
    let failed: (reason: unknown) => void = () => undefined;
    const onFailed = vi.fn();
    start(BLOCKS, true, undefined, {
      storeImage: () =>
        new Promise((resolve, reject) => ((stored = resolve as (value: unknown) => void), (failed = reject))),
      onImageFailed: onFailed,
    });
    for (const ok of [true, false]) {
      go('a');
      caret(at('první') + 5);
      editor.view.pasteHTML(
        `<img src="data:image/${ok ? 'png;base64,iVBORw0KGgo=' : 'jpeg;base64,/9j/4AAQSkZJRg=='}">`,
      );
      expect(shownPart(editor.state).key).toBe('a');
      await vi.waitFor(() => expect(editor.storage).toHaveProperty('pastedImages'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      go('b');
      caret(at('druhý') + 2);
      const before = { pos: editor.state.selection.$from.parentOffset, count: texts().length };
      if (ok) stored({ image: { imageId: 'c'.repeat(24) }, url: 'blob:y' });
      else failed(new Error('x'));
      await vi.waitFor(() => expect(editor.getHTML().includes('data:image')).toBe(false));
      expect(shownPart(editor.state).key).toBe('b');
      expect(editor.state.selection.$from.parentOffset).toBe(before.pos);
    }
    expect(onFailed).toHaveBeenCalledOnce();
  });
});
