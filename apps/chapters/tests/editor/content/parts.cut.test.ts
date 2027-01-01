// @vitest-environment jsdom
// A subchapter moved by cut and paste (CH-016, CH-060) keeps the id of its name, under which its 3D model is stored.
import { afterEach, describe, expect, it } from 'vitest';
import { undo } from '@tiptap/pm/history';
import { TextSelection } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/core';
import type { ContentBlock } from '@mish/content';
import { createChapterEditor } from '../../../src/editor/content/createEditor';
import { BLOCK_IDS_META, setByPart } from '../../../src/editor/content/parts';

globalThis.ClipboardEvent ??= class extends Event {} as unknown as typeof ClipboardEvent;

const p = (id: string, text: string): ContentBlock => ({ id, type: 'paragraph', data: { text } });
const h = (id: string, text: string): ContentBlock => ({ id, type: 'header', data: { text, level: 1 } });
const BLOCKS = [h('a', 'Alfa'), p('a1', 'jedna'), h('b', 'Beta'), p('b1', 'dva'), h('c', 'Gama'), p('c1', 'tri')];

let editor: Editor;
afterEach(() => editor.destroy());

function open(byPart: boolean, blocks: ContentBlock[] = BLOCKS) {
  editor = createChapterEditor({
    element: document.body.appendChild(document.createElement('div')),
    content: { blocks },
    label: 'Obsah',
    captionLabels: { table: 'Tabulka', quote: 'Citát' },
    onAreaLinkRequest: () => undefined,
  });
  if (byPart) setByPart(editor.view, true);
  editor.view.setProps({ handleScrollToSelection: () => true });
}

/** The position before or after the text of the block with this text. */
function edge(text: string, end = false): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isTextblock && node.textContent === text) found = pos + 1 + (end ? text.length : 0);
  });
  expect(found).toBeGreaterThanOrEqual(0);
  return found;
}
/** Selects, opening the subchapter it is in first: by subchapter a move of the caret alone never leaves the shown one. */
function select(from: number, to = from) {
  if (editor.view.dom.querySelector(':scope > [hidden]')) setByPart(editor.view, true, from);
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
}

function cut(): string {
  const written: Record<string, string> = {};
  const data = { clearData: () => undefined, setData: (type: string, value: string) => (written[type] = value) };
  const event = new Event('cut', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: data });
  editor.view.dom.dispatchEvent(event);
  return written['text/html']!;
}
const paste = (html: string) => editor.view.pasteHTML(html);

/** `id:text` of every block; a new id shows as `?`. */
const blocks = () =>
  editor.state.doc.content.content.map((node) => {
    const bid = String(node.attrs['bid']);
    return `${/^[abc]1?$/.test(bid) ? bid : '?'}:${node.textContent}`;
  });
const ALL = ['a:Alfa', 'a1:jedna', 'b:Beta', 'b1:dva', 'c:Gama', 'c1:tri'];
const MOVED = ['a:Alfa', 'a1:jedna', 'c:Gama', 'c1:tri', 'b:Beta', 'b1:dva'];

describe.each([
  ['the whole chapter', false],
  ['by subchapter', true],
])('cut of a whole subchapter, %s', (_name, byPart) => {
  const cutBeta = () => {
    select(edge('Beta'));
    select(edge('Beta'), edge('dva', true));
    return cut();
  };

  it('leaves nothing behind, keeps the id where it is pasted, and undo gives everything back', () => {
    open(byPart);
    const html = cutBeta();
    expect(blocks()).toEqual(['a:Alfa', 'a1:jedna', 'c:Gama', 'c1:tri']);
    select(edge('tri', true));
    paste(html);
    expect(blocks()).toEqual(MOVED);
    undo(editor.state, editor.view.dispatch);
    undo(editor.state, editor.view.dispatch);
    expect(blocks()).toEqual(ALL);
  });

  it.each([
    ['before another name', () => select(edge('Alfa'))],
    ['right where it was cut', () => undefined],
  ])('keeps the id pasted %s', (_where, at) => {
    open(byPart);
    const html = cutBeta();
    at();
    paste(html);
    // By subchapter the caret gets an empty line after what was added at the end of the shown one.
    expect(blocks().filter((block) => block !== '?:')).toContain('b:Beta');
    expect(blocks().filter((block) => block !== '?:')).toHaveLength(ALL.length);
  });

  it.each([
    ['below it', () => select(edge('dva', true))],
    ['before a name above it', () => select(edge('Alfa'))],
    ['inside the text above it', () => select(edge('jedna', true))],
  ])('gives a second paste %s an id of its own', (_where, at) => {
    open(byPart);
    const html = cutBeta();
    select(edge('tri', true));
    paste(html);
    at();
    paste(html);
    expect(blocks().filter((block) => block === 'b:Beta')).toHaveLength(1);
    expect(blocks().filter((block) => block === '?:Beta')).toHaveLength(1);
    const bids = editor.state.doc.content.content.map((node) => node.attrs['bid'] as string);
    expect(new Set(bids).size).toBe(bids.length);
    // The first paste is the one that stays itself: its text is still under its name.
    const all = blocks();
    expect(all[all.indexOf('b:Beta') - 1]).toBe('c1:tri');
  });

  it.each([
    ['its name', 'Beta', 'Beta'],
    ['its text', 'dva', 'dva'],
  ])('keeps the name where only %s is cut', (_what, from, to) => {
    open(byPart);
    select(edge(from));
    select(edge(from), edge(to, true));
    cut();
    expect(blocks().map((block) => block.split(':')[0])).toEqual(['a', 'a1', 'b', 'b1', 'c', 'c1']);
  });

  it.each<[string, ContentBlock, string]>([
    ['a table', { id: 'b1', type: 'table', data: { withHeadings: false, content: [['x', 'dva']] } }, 'dva'],
    ['a quote', { id: 'b1', type: 'quote', data: { text: 'dva', caption: '', alignment: 'left' } }, 'dva'],
  ])('takes a subchapter ending with %s with an empty caption', (_what, last, text) => {
    open(byPart, [...BLOCKS.slice(0, 3), last, ...BLOCKS.slice(4)]);
    const captions = () => editor.state.doc.content.content.filter((node) => node.type.name === 'caption').length;
    expect(captions()).toBe(1);
    select(edge('Beta'));
    select(edge('Beta'), edge(text, true));
    const html = cut();
    expect(blocks().map((block) => block.split(':')[0])).toEqual(['a', 'a1', 'c', 'c1']);
    expect(captions()).toBe(0);
    select(edge('Alfa'));
    paste(html);
    expect(blocks()[0]).toBe('b:Beta');
    expect(captions()).toBe(1);
  });

  it.each<[string, ContentBlock[], () => [number, number]]>([
    ['nothing under its name', [], () => [edge('Beta'), edge('Beta', true)]],
    ['an empty line under its name', [p('b1', '')], () => [edge('Beta'), edge('Beta', true)]],
    // The whole chapter only: by subchapter a selection does not leave the shown one.
    ...(byPart
      ? []
      : ([['a selection up to the next name', [], () => [edge('Beta'), edge('Gama')]]] as [
          string,
          ContentBlock[],
          () => [number, number],
        ][])),
  ])('moves a subchapter without text by its name: %s', (_what, body, range) => {
    const blocksBefore = [...BLOCKS.slice(0, 3), ...body, ...BLOCKS.slice(4)];
    open(byPart, blocksBefore);
    const before = blocks();
    select(edge('Beta'));
    select(...range());
    const html = cut();
    expect(blocks()).toEqual(['a:Alfa', 'a1:jedna', 'c:Gama', 'c1:tri']);
    select(edge('Alfa'));
    paste(html);
    expect(blocks()).toEqual([...before.slice(2, -2), 'a:Alfa', 'a1:jedna', 'c:Gama', 'c1:tri']);
    undo(editor.state, editor.view.dispatch);
    undo(editor.state, editor.view.dispatch);
    expect(blocks()).toEqual(before);
  });

  it('keeps the name where a picture stands under it', () => {
    const picture: ContentBlock = {
      id: 'b1',
      type: 'image',
      data: { file: { url: 'data:image/png;base64,iVBORw0KGgo=' }, alt: 'kost', caption: '' },
    };
    open(byPart, [...BLOCKS.slice(0, 3), picture, ...BLOCKS.slice(4)]);
    select(edge('Beta'));
    select(edge('Beta'), edge('Beta', true));
    cut();
    expect(blocks().map((block) => block.split(':')[0])).toEqual(['a', 'a1', 'b', 'b1', 'c', 'c1']);
  });

  it('keeps the name where the cut starts inside it', () => {
    open(byPart);
    select(edge('Beta') + 1);
    select(edge('Beta') + 1, edge('dva', true));
    cut();
    expect(blocks()).toContain('b:B');
  });

  it('takes the last subchapter and the empty line under it', () => {
    open(byPart, [...BLOCKS, p('end', '')]);
    select(edge('Gama'));
    select(edge('Gama'), edge('tri', true));
    cut();
    expect(blocks()).toEqual(ALL.slice(0, 4));
  });
});

describe('cut and copy across the whole chapter', () => {
  it('cuts only what is selected where the selection ends inside a text', () => {
    open(false);
    select(edge('Beta'), edge('dva') + 1);
    cut();
    expect(editor.state.doc.textContent).toBe('AlfajednavaGamatri');
  });

  it('takes a subchapter selected up to the next name, which stays', () => {
    open(false);
    select(edge('Beta'), edge('Gama'));
    const html = cut();
    expect(blocks()).toEqual(['a:Alfa', 'a1:jedna', 'c:Gama', 'c1:tri']);
    select(edge('Alfa'));
    paste(html);
    expect(blocks()).toEqual(['b:Beta', 'b1:dva', 'a:Alfa', 'a1:jedna', 'c:Gama', 'c1:tri']);
  });

  it('refuses a change of a hidden subchapter, the new block ids aside', () => {
    open(true);
    const change = () => editor.state.tr.insertText('x', edge('tri'));
    editor.view.dispatch(change());
    expect(blocks()).toEqual(ALL);
    editor.view.dispatch(change().setMeta(BLOCK_IDS_META, true));
    expect(blocks()).toContain('c1:xtri');
  });

  it('takes two subchapters, and the only one', () => {
    open(false);
    select(edge('Beta'), edge('tri', true));
    const html = cut();
    expect(blocks()).toEqual(ALL.slice(0, 2));
    select(edge('jedna', true));
    paste(html);
    expect(blocks()).toEqual(ALL);
    select(edge('Alfa'), edge('tri', true));
    cut();
    expect(editor.state.doc.textContent).toBe('');
    undo(editor.state, editor.view.dispatch);
    expect(blocks()).toEqual(ALL);
  });

  it('leaves the original its id where a copy of it is pasted', () => {
    open(false);
    select(edge('Beta'), edge('dva', true));
    const html = editor.view.serializeForClipboard(editor.state.selection.content()).dom.innerHTML;
    select(edge('Alfa'));
    paste(html);
    expect(blocks().filter((block) => block.endsWith(':Beta'))).toEqual(['?:Beta', 'b:Beta']);
  });
});
