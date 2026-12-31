// Editing by subchapter (CH-060): the one document and the one editor stay, the blocks outside the shown part are only
// hidden. The shown part is the part the selection is in, so whatever moves the selection (a finding, undo, a search of
// the browser, a new level-1 heading) opens its part; a plain move of the caret never leaves it, and no edit reaches
// past it. Positions are of top-level nodes; headings inside lists or quotes start no subchapter.
import { Extension } from '@tiptap/core';
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history';
import type { Node as PmNode, ResolvedPos, Slice } from '@tiptap/pm/model';
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type EditorState,
  type SelectionBookmark,
  type Transaction,
} from '@tiptap/pm/state';
import type { Mappable } from '@tiptap/pm/transform';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

export interface Part {
  /** Block id of the level-1 heading (the subchapter id); `''` = the introduction. */
  key: string;
  from: number;
  to: number;
  title: string;
}

const isTitle = (node: PmNode) => node.type.name === 'heading' && node.attrs['level'] === 1;

/** The introduction (where the document does not start with a heading) and one part per level-1 heading. */
export function partsOf(doc: PmNode): Part[] {
  const parts: Part[] = [];
  doc.forEach((node, offset) => {
    if (isTitle(node))
      parts.push({ key: String(node.attrs['bid'] ?? ''), from: offset, to: 0, title: node.textContent.trim() });
    else if (offset === 0) parts.push({ key: '', from: 0, to: 0, title: '' });
  });
  parts.forEach((part, i) => (part.to = parts[i + 1]?.from ?? doc.content.size));
  return parts;
}

export const partAt = (parts: readonly Part[], pos: number): Part =>
  parts.findLast((part) => part.from <= pos) ?? parts[0]!;

export const shownPart = (state: EditorState) => partAt(partsOf(state.doc), state.selection.from);

export const hasIntro = (parts: readonly Part[]) => parts[0]?.key === '' && parts[0].from === 0;

/** Anything besides its heading: what "delete" asks about. */
export function hasContent(doc: PmNode, part: Part): boolean {
  const body = doc.slice(bodyStart(doc, part), part.to).content;
  return body.childCount > 1 || (body.childCount === 1 && (body.child(0).content.size > 0 || body.child(0).isLeaf));
}

function bodyStart(doc: PmNode, part: Part): number {
  const first = doc.nodeAt(part.from);
  return first && isTitle(first) ? part.from + first.nodeSize : part.from;
}

/**
 * Everything of a part after its heading, as whole blocks (a picture or a table at either end included): what "select
 * all" takes, so that typing over it or deleting it never takes the subchapter, its id and its model with it.
 */
export class BodySelection extends Selection {
  constructor($from: ResolvedPos, $to: ResolvedPos) {
    super($from, $to);
  }

  override replace(tr: Transaction, content?: Slice) {
    if (content && content.size > 0) return super.replace(tr, content);
    // Emptied: an empty line stays for the caret, under the heading.
    tr.replaceWith(this.from, this.to, this.$from.doc.type.schema.nodes['paragraph']!.create());
    tr.setSelection(TextSelection.create(tr.doc, this.from + 1));
  }

  override eq(other: Selection) {
    return other instanceof BodySelection && other.from === this.from && other.to === this.to;
  }

  override map(doc: PmNode, mapping: Mappable): Selection {
    return TextSelection.between(doc.resolve(mapping.map(this.from)), doc.resolve(mapping.map(this.to, -1)));
  }

  override toJSON() {
    return { type: 'mishBody', from: this.from, to: this.to };
  }

  static override fromJSON(doc: PmNode, json: { from: number; to: number }) {
    return new BodySelection(doc.resolve(json.from), doc.resolve(json.to));
  }

  override getBookmark(): SelectionBookmark {
    return TextSelection.between(this.$from, this.$to).getBookmark();
  }
}
Selection.jsonID('mishBody', BodySelection);

/** The body of the part, or its heading's text while the caret is in the heading or there is nothing under it. */
function selectPart(doc: PmNode, part: Part, caret: number): Selection {
  const start = bodyStart(doc, part);
  if (start > part.from && (caret < start || start >= part.to))
    return TextSelection.create(doc, part.from + 1, start - 1);
  return new BodySelection(doc.resolve(start), doc.resolve(part.to));
}

export interface PartsMeta {
  on?: boolean;
  /** Meant to go to another part (the list, a finding, the browser's search). */
  move?: boolean;
}

interface PartsState {
  on: boolean;
  part: Part | null;
  hidden: DecorationSet;
}

export const partsKey = new PluginKey<PartsState>('mishParts');

/** The blocks outside the shown part: out of sight and out of the accessibility tree, but findable by the browser. */
function hide(doc: PmNode, part: Part): DecorationSet {
  const decorations: Decoration[] = [];
  doc.forEach((node, offset) => {
    if (offset >= part.from && offset < part.to) return;
    decorations.push(
      Decoration.node(offset, offset + node.nodeSize, {
        // `content-visibility` does nothing to a picture itself.
        hidden: node.type.name === 'image' ? '' : 'until-found',
        'aria-hidden': 'true',
      }),
    );
  });
  return DecorationSet.create(doc, decorations);
}

function stateFor(on: boolean, state: EditorState): PartsState {
  if (!on) return { on, part: null, hidden: DecorationSet.empty };
  const part = shownPart(state);
  return { on, part, hidden: hide(state.doc, part) };
}

/** Whether the blocks before and after the part are as they were. */
function keptOutside(doc: PmNode, next: PmNode, part: Part): boolean {
  const before = doc.resolve(part.from).index(0);
  const after = doc.childCount - (part.to >= doc.content.size ? doc.childCount : doc.resolve(part.to).index(0));
  if (next.childCount < before + after) return false;
  for (let i = 0; i < before; i++) if (!next.child(i).eq(doc.child(i))) return false;
  for (let i = 1; i <= after; i++) if (!next.child(next.childCount - i).eq(doc.child(doc.childCount - i))) return false;
  return true;
}

const inside = (selection: Selection, part: Part) => selection.from >= part.from && selection.to <= part.to;

export function partsPlugin(on = false) {
  return new Plugin<PartsState>({
    key: partsKey,
    state: {
      init: (_config, state) => stateFor(on, state),
      apply: (tr, value, _old, state) => {
        const next = (tr.getMeta(partsKey) as PartsMeta | undefined)?.on ?? value.on;
        if (!next) return value.on ? stateFor(false, state) : value;
        const part = shownPart(state);
        if (value.on && !tr.docChanged && value.part?.from === part.from && value.part.to === part.to) return value;
        return stateFor(true, state);
      },
    },
    filterTransaction: (tr, state) => {
      if (!partsKey.getState(state)?.on || !tr.docChanged) return true;
      // Undo, the lists' own moves and what the editor does by itself (ids, a picture just stored) go anywhere.
      if (isHistoryTransaction(tr) || tr.getMeta(partsKey) || tr.getMeta('appendedTransaction')) return true;
      if (tr.getMeta('addToHistory') === false) return true;
      return keptOutside(state.doc, tr.doc, shownPart(state));
    },
    // A caret or a selection that walks past the edge (arrows, Shift, a phone's "select all") stays in its part.
    appendTransaction: (transactions, old, state) => {
      if (!partsKey.getState(state)?.on || transactions.some((tr) => tr.docChanged || tr.getMeta(partsKey)))
        return null;
      if (!transactions.some((tr) => tr.selectionSet)) return null;
      const part = shownPart(old);
      const { selection } = state;
      if (inside(selection, part)) return null;
      let kept = old.selection;
      if (selection.from <= part.from && selection.to >= part.to) kept = selectPart(state.doc, part, part.to);
      else if (inside(TextSelection.create(state.doc, selection.anchor), part)) {
        const head = Math.min(Math.max(selection.head, part.from + 1), part.to - 1);
        kept = TextSelection.between(selection.$anchor, state.doc.resolve(head));
      }
      return state.tr.setSelection(kept);
    },
    props: {
      decorations: (state) => partsKey.getState(state)?.hidden,
    },
    view: (view) => {
      // The browser's search found something in a hidden block: its part opens.
      const found = (event: Event) => {
        if (!(event.target instanceof HTMLElement) || !partsKey.getState(view.state)?.on) return;
        const pos = view.posAtDOM(event.target, 0);
        view.dispatch(
          view.state.tr.setSelection(Selection.near(view.state.doc.resolve(pos))).setMeta(partsKey, { move: true }),
        );
      };
      view.dom.addEventListener('beforematch', found);
      return { destroy: () => view.dom.removeEventListener('beforematch', found) };
    },
  });
}

export const Parts = Extension.create({
  name: 'parts',
  // Before the editor's own "select all".
  priority: 1000,
  addProseMirrorPlugins: () => [partsPlugin()],
  addKeyboardShortcuts() {
    // The editor's own deletion would take the whole body and leave the caret in the subchapter's name.
    const empty = () => {
      const { state, view } = this.editor;
      if (!(state.selection instanceof BodySelection)) return false;
      view.dispatch(state.tr.deleteSelection().scrollIntoView());
      return true;
    };
    return {
      Backspace: empty,
      Delete: empty,
      'Mod-a': () => {
        const { state, view } = this.editor;
        const value = partsKey.getState(state);
        if (!value?.on) return false;
        view.dispatch(state.tr.setSelection(selectPart(state.doc, shownPart(state), state.selection.from)));
        return true;
      },
    };
  },
});

export function setByPart(view: EditorView, on: boolean, caret?: number) {
  const { tr, doc } = view.state;
  const { selection } = view.state;
  // A selection across parts collapses to where it ends.
  if (caret !== undefined) tr.setSelection(Selection.near(doc.resolve(caret)));
  else if (on && !inside(selection, partAt(partsOf(doc), selection.from)))
    tr.setSelection(Selection.near(selection.$from));
  view.dispatch(tr.setMeta(partsKey, { on, move: true } satisfies PartsMeta));
}

/** The end of the part's heading, or the start of the introduction. */
const partStart = (doc: PmNode, part: Part) =>
  Selection.near(doc.resolve(part.key === '' ? part.from : bodyStart(doc, part) - 1), part.key === '' ? 1 : -1);

/** One undo step of its own that goes where it says. */
const listStep = (tr: Transaction) => closeHistory(tr).setMeta(partsKey, { move: true } satisfies PartsMeta);

export function openPart(view: EditorView, part: Part) {
  view.dispatch(view.state.tr.setSelection(partStart(view.state.doc, part)).setMeta(partsKey, { move: true }));
}

export function selectTitle(view: EditorView, part: Part) {
  const { doc, tr } = view.state;
  const title = TextSelection.create(doc, part.from + 1, bodyStart(doc, part) - 1);
  view.dispatch(tr.setSelection(title).setMeta(partsKey, { move: true }));
}

/** A new, empty subchapter after the shown part, the caret in its name. */
export function addPart(view: EditorView) {
  const { state } = view;
  const { heading, paragraph } = state.schema.nodes;
  const nodes = [heading!.create({ level: 1 }), paragraph!.create()];
  const only = state.doc.childCount === 1 ? state.doc.child(0) : null;
  const empty = only != null && only.type === paragraph && only.content.size === 0;
  const at = empty ? 0 : shownPart(state).to;
  const tr = empty ? state.tr.replaceWith(0, state.doc.content.size, nodes) : state.tr.insert(at, nodes);
  view.dispatch(listStep(tr.setSelection(TextSelection.create(tr.doc, at + 1))));
}

export function addIntro(view: EditorView) {
  const tr = view.state.tr.insert(0, view.state.schema.nodes['paragraph']!.create());
  view.dispatch(listStep(tr.setSelection(TextSelection.create(tr.doc, 1))));
}

/** Swaps a subchapter with the one above or below it; the introduction stays first. */
export function movePart(view: EditorView, key: string, by: -1 | 1) {
  const { state } = view;
  const titled = partsOf(state.doc).filter((part) => part.key !== '');
  const index = titled.findIndex((part) => part.key === key);
  const part = titled[index];
  const other = titled[index + by];
  if (!part || !other) return;
  const content = state.doc.slice(part.from, part.to).content;
  const at = by < 0 ? other.from : part.from + (other.to - other.from);
  const tr = state.tr.delete(part.from, part.to).insert(at, content);
  view.dispatch(listStep(tr.setSelection(partStart(tr.doc, { ...part, from: at, to: at + content.size }))));
}

/** Deletes a subchapter with everything in it and shows the one before (or the one that took its place). */
export function deletePart(view: EditorView, key: string) {
  const { state } = view;
  const parts = partsOf(state.doc);
  const index = parts.findIndex((part) => part.key === key);
  const part = parts[index];
  if (!part) return;
  const tr = state.tr.delete(part.from, part.to);
  const left = partsOf(tr.doc);
  const next = left[Math.max(index - 1, 0)] ?? left[0];
  if (next) tr.setSelection(partStart(tr.doc, next));
  view.dispatch(listStep(tr));
}

/** What a change did to the subchapters, for the editor to say. */
export type PartsNotice =
  { kind: 'added'; count: number } | { kind: 'merged' } | { kind: 'opened'; key: string } | null;

export function noticeOf(before: EditorState, after: EditorState, tr: Transaction): PartsNotice {
  if (!partsKey.getState(after)?.on || tr.getMeta(partsKey)) return null;
  const titles = (state: EditorState) => partsOf(state.doc).filter((part) => part.key !== '').length;
  if (isHistoryTransaction(tr)) {
    const key = shownPart(after).key;
    return shownPart(before).key === key ? null : { kind: 'opened', key };
  }
  const by = titles(after) - titles(before);
  if (by > 0) return { kind: 'added', count: by };
  return by < 0 ? { kind: 'merged' } : null;
}
