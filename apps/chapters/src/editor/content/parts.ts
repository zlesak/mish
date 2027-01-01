// Editing by subchapter (CH-060): the one document and the one editor stay, the blocks outside the shown part are only
// hidden. The shown part is the part the selection is in, so whatever moves the selection (a finding, undo, a search of
// the browser, a new level-1 heading) opens its part; a plain move of the caret never leaves it. One rule for every
// ordinary edit: what it adds and the selection stay in the shown part, under its heading, and an edit that would reach
// past the part is refused and said. Positions are of top-level nodes; headings inside lists or quotes start no
// subchapter.
import { Extension, type ChainedCommands, type Content } from '@tiptap/core';
import { GapCursor } from '@tiptap/pm/gapcursor';
import { closeHistory, isHistoryTransaction, redoDepth } from '@tiptap/pm/history';
import { Fragment, Slice, type Node as PmNode, type ResolvedPos } from '@tiptap/pm/model';
import {
  NodeSelection,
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
import { newBlockId } from './convert';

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

/** The shown part; the line at its end that is not in the document (EndLine) is its, not the next one's. */
export const shownPart = (state: EditorState) =>
  partAt(partsOf(state.doc), state.selection.from - (state.selection instanceof EndLine ? 1 : 0));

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

/** A block with no line of its own to write after it. */
const endsHard = (node: PmNode) => ['table', 'image', 'unconverted'].includes(node.type.name);

/** A name, a block with no line of its own, or the document's edge. */
const isShut = (node: PmNode | null) => !node || node.type.name === 'heading' || endsHard(node);

/**
 * Whether a subchapter ends at `pos` with no line to write on: under such a block with another heading or nothing after
 * it, or under a heading (its own name, when it is empty) with the next subchapter or nothing after it.
 */
function isDeadEnd(doc: PmNode, pos: number): boolean {
  const $pos = doc.resolve(pos);
  const { nodeBefore: last, nodeAfter: next } = $pos;
  if ($pos.depth !== 0 || !last || !isShut(last)) return false;
  return !next || (endsHard(last) ? next.type.name === 'heading' : isTitle(next));
}

/**
 * Whether the line can stand at `pos`: between two of those, with no text on either side. Beyond the dead ends this is
 * where the caret goes rather than into a name it was not in (the very start, between two pictures).
 */
function holdsLine(doc: PmNode, pos: number): boolean {
  const $pos = doc.resolve(pos);
  return $pos.depth === 0 && isShut($pos.nodeBefore) && isShut($pos.nodeAfter);
}

/**
 * The line to write on after a block that ends a subchapter. It is drawn (as a gap cursor) but is not in the document
 * until something is written there, so nothing empty is ever saved.
 */
export class EndLine extends GapCursor {
  static at(doc: PmNode, pos: number): Selection {
    return holdsLine(doc, pos) ? new EndLine(doc.resolve(pos)) : Selection.near(doc.resolve(pos), -1);
  }

  /**
   * The line as it was, after a change of the document: also the one Delete left above a name, after text, which `at`
   * would not put there.
   */
  private static kept(doc: PmNode, pos: number): Selection {
    const $pos = doc.resolve(pos);
    return $pos.depth === 0 && $pos.nodeAfter?.type.name === 'heading' ? new EndLine($pos) : EndLine.at(doc, pos);
  }

  override map(doc: PmNode, mapping: Mappable): Selection {
    const to = mapping.map(this.head);
    // Something put where the line is takes the caret with it.
    return mapping.map(this.head, -1) === to ? EndLine.kept(doc, to) : EndLine.at(doc, to);
  }

  override getBookmark(): SelectionBookmark {
    const bookmark = (pos: number): SelectionBookmark => ({
      map: (mapping) => bookmark(mapping.map(pos)),
      resolve: (doc) => EndLine.kept(doc, pos),
    });
    return bookmark(this.head);
  }
}

/** From the end of a block that ends a subchapter on to the line under it. */
function ontoEndLine(view: EditorView, key: string): boolean {
  const { selection, doc } = view.state;
  const { $from, empty } = selection;
  let end: number | null = null;
  if (selection instanceof NodeSelection) end = selection.to;
  else if (empty && $from.depth > 1 && $from.node(1).type.name === 'table') {
    const last =
      key === 'ArrowDown'
        ? $from.index(1) === $from.node(1).childCount - 1 &&
          $from.index(-1) === $from.node(-1).childCount - 1 &&
          view.endOfTextblock('down')
        : $from.parentOffset === $from.parent.content.size &&
          (Selection.findFrom(doc.resolve($from.after()), 1, true)?.from ?? Infinity) >= $from.after(1);
    if (last) end = $from.after(1);
  }
  if (end === null || !isDeadEnd(doc, end)) return false;
  view.dispatch(view.state.tr.setSelection(EndLine.at(doc, end)).scrollIntoView());
  return true;
}

/** The line is put into the document, for what formats it. */
export function writeEndLine(view: EditorView) {
  const { selection, tr } = view.state;
  if (selection instanceof EndLine) view.dispatch(lineAt(tr, selection.from));
}

/** On the line under such a block, a click or a tap. */
function toEndLine(view: EditorView, y: number): boolean {
  const end = deadEndAt(view, y);
  if (end === null) return false;
  view.dispatch(view.state.tr.setSelection(EndLine.at(view.state.doc, end)));
  view.focus();
  return true;
}

/**
 * After a press for the browser's menu on that line: some browsers select the word nearest to it, in the name below,
 * even with the press's default prevented. Nothing new is selected until the next press or key, or until what this
 * returns is called.
 */
function selectNothing(root: Document) {
  const refuse = (event: Event) => event.preventDefault();
  const next = ['mousedown', 'keydown', 'touchstart'];
  const stop = () => {
    root.removeEventListener('selectstart', refuse, true);
    for (const type of next) root.removeEventListener(type, stop, true);
  };
  root.addEventListener('selectstart', refuse, true);
  for (const type of next) root.addEventListener(type, stop, true);
  return stop;
}

/** A drag begun on that line selects from it; unlike the editor's own drag it does not scroll the window. */
function dragFromEndLine(view: EditorView, press: MouseEvent) {
  const root = view.dom.ownerDocument;
  const from = view.state.selection.from;
  const stop = () => {
    root.removeEventListener('mousemove', move);
    root.removeEventListener('mouseup', stop);
  };
  const move = (event: MouseEvent) => {
    if (!(event.buttons & 1)) return stop();
    const near = Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) <= TAP_PX;
    const to = near ? null : view.posAtCoords({ left: event.clientX, top: event.clientY });
    if (!near && !to) return;
    const { doc, selection } = view.state;
    // Back in the gap, the line again: a selection from here to here would be read on into the name below.
    const next =
      !to || to.pos === from ? EndLine.at(doc, from) : TextSelection.between(doc.resolve(from), doc.resolve(to.pos));
    if (!next.eq(selection)) view.dispatch(view.state.tr.setSelection(next));
  };
  root.addEventListener('mousemove', move);
  root.addEventListener('mouseup', stop);
}

/** A click under a block that ends a subchapter, above whatever is shown next. */
function deadEndAt(view: EditorView, y: number): number | null {
  const { doc } = view.state;
  const shown = partsKey.getState(view.state)?.on ? shownPart(view.state) : null;
  const box = (pos: number) => (view.nodeDOM(pos) as HTMLElement | null)?.getBoundingClientRect();
  let found: number | null = null;
  doc.forEach((node, offset) => {
    const end = offset + node.nodeSize;
    if (found !== null || !isDeadEnd(doc, end) || (shown && end !== shown.to)) return;
    const above = box(offset);
    // By subchapter the next heading is hidden and limits nothing.
    const below = !shown && end < doc.content.size ? box(end) : undefined;
    if (above && y > above.bottom && (!below || y < below.top)) found = end;
  });
  return found;
}

/** What is pasted on the line under such a block becomes blocks of their own there, never part of the heading. */
function putOnEndLine(view: EditorView, slice: Slice) {
  const at = view.state.selection.from;
  const content = slice.content.firstChild!.isInline
    ? Fragment.from(view.state.schema.nodes['paragraph']!.create(null, slice.content))
    : slice.content;
  const tr = view.state.tr.replace(at, at, new Slice(content, 0, 0));
  view.dispatch(tr.setSelection(EndLine.at(tr.doc, tr.mapping.map(at, 1))).scrollIntoView());
}

/** Text before the first pasted name stays above it, as in the whole chapter. */
const PASTED_BEFORE = 'mishPastedBefore';

const hasTitle = (slice: Slice) => slice.content.content.some(isTitle);

/**
 * Subchapters pasted with the caret at the start of a subchapter's name go before it: that one keeps its name, text, id
 * and model. By subchapter the first pasted one is shown.
 */
function putBeforeTitle(view: EditorView, slice: Slice): boolean {
  const { selection, doc } = view.state;
  const { $from, empty } = selection;
  if (!empty || $from.depth !== 1 || $from.parentOffset > 0 || !isTitle($from.parent) || !$from.parent.content.size)
    return false;
  const used = new Set(doc.content.content.map((node) => node.attrs['bid'] as unknown));
  // Ids at once (the heading that stays is told from the new ones by them), new ones for copies of what is still there.
  const content = Fragment.from(
    slice.content.content.map((node) => {
      const bid = node.attrs['bid'] as string | null | undefined;
      if (bid === undefined || (bid && !used.has(bid))) return node;
      return node.type.create({ ...node.attrs, bid: newBlockId() }, node.content, node.marks);
    }),
  );
  const at = $from.before();
  const tr = view.state.tr.insert(at, content);
  let caret = at + content.size;
  if (partsKey.getState(view.state)?.on) {
    // The end of the first pasted subchapter.
    const first = partsOf(tr.doc).find((part) => part.key !== '' && part.from >= at && part.from < caret);
    if (first) caret = Math.min(first.to, caret);
  }
  view.dispatch(
    tr
      .setSelection(Selection.near(tr.doc.resolve(caret), -1))
      .setMeta(PASTED_BEFORE, true)
      .scrollIntoView(),
  );
  return true;
}

/**
 * The whole subchapters in the selection: from the start of a name to the end of a subchapter's text (or to the start
 * of the next name); of one without text its name is enough. Null for anything less.
 */
function wholeParts({ doc, selection }: EditorState): { from: number; to: number } | null {
  const { $from, $to, empty } = selection;
  if (empty || $from.depth !== 1 || $from.parentOffset > 0 || !isTitle($from.parent)) return null;
  const from = $from.before();
  let to: number;
  if ($to.depth === 1 && $to.parentOffset === 0 && isTitle($to.parent)) to = $to.before();
  else {
    if ($to.parentOffset < $to.parent.content.size) return null;
    to = $to.after(1);
    // No more text in its last block (a list, a table), and nothing but empty lines and empty captions up to the next
    // name.
    if ((Selection.findFrom(doc.resolve($to.after()), 1, true)?.from ?? Infinity) < to) return null;
    const blank = (node: PmNode) => ['paragraph', 'caption'].includes(node.type.name) && !node.content.size;
    for (let next = doc.nodeAt(to); next && blank(next); next = doc.nodeAt(to)) to += next.nodeSize;
    const next = doc.nodeAt(to);
    if (next && !isTitle(next)) return null;
  }
  return { from, to };
}

/**
 * Cut of whole subchapters takes them with their names: no empty name stays behind with the id and the model, and the
 * pasted one, whole blocks, keeps them.
 */
function cutParts(view: EditorView, event: ClipboardEvent): boolean {
  const range = wholeParts(view.state);
  const data = event.clipboardData;
  if (!range || !data) return false;
  event.preventDefault();
  const { dom, text } = view.serializeForClipboard(view.state.doc.slice(range.from, range.to));
  data.clearData();
  data.setData('text/html', dom.innerHTML);
  data.setData('text/plain', text);
  const tr = view.state.tr.delete(range.from, range.to);
  view.dispatch(
    tr
      .setSelection(EndLine.at(tr.doc, Math.min(range.from, tr.doc.content.size)))
      .setMeta(partsKey, { move: true } satisfies PartsMeta)
      .setMeta('uiEvent', 'cut')
      .scrollIntoView(),
  );
  return true;
}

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

/** A name the author's caret was in when an edit was made, with the document as it was: what Undo gives back. */
interface Stood {
  doc: PmNode;
  bid: string;
}
const STOOD_KEPT = 100;

/** An edit of the author's own, not the history's nor what the editor does by itself. */
const isAuthors = (tr: Transaction) =>
  tr.docChanged &&
  !isHistoryTransaction(tr) &&
  !tr.getMeta('appendedTransaction') &&
  tr.getMeta('addToHistory') !== false;

interface PartsState {
  stood: readonly Stood[];
  on: boolean;
  part: Part | null;
  hidden: DecorationSet;
}

export const partsKey = new PluginKey<PartsState>('mishParts');

/** Marks the new block ids an edit needed (BlockIds): they go anywhere, like all the editor does by itself. */
export const BLOCK_IDS_META = 'mishBlockIds';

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

function stateFor(on: boolean, state: EditorState, stood: readonly Stood[] = []): PartsState {
  if (!on) return { on, part: null, hidden: DecorationSet.empty, stood };
  const part = shownPart(state);
  return { on, part, hidden: hide(state.doc, part), stood };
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

/** Where the body of the shown part starts, if `pos` is in its heading; else null. */
export function underTitle(state: EditorState, pos = state.selection.from): number | null {
  if (!partsKey.getState(state)?.on) return null;
  const part = shownPart(state);
  const start = bodyStart(state.doc, part);
  return pos > part.from && pos < start ? start : null;
}

/**
 * A block from the menu; with the caret in the shown part's heading it goes right under it and the heading stays
 * whole. `caret`: where in the new block the caret goes (else after it).
 */
export function insertBlock(chain: ChainedCommands, state: EditorState, content: Content, caret?: number) {
  const at = underTitle(state);
  if (at === null) return chain.insertContent(content);
  const next = chain.insertContentAt(at, content);
  return caret === undefined ? next : next.setTextSelection(at + caret);
}

/** The caret in the empty line at `pos`, which is made first where there is none. */
function lineAt(tr: Transaction, pos: number): Transaction {
  const node = tr.doc.nodeAt(pos);
  if (!node || node.type.name !== 'paragraph' || node.content.size > 0)
    tr.insert(pos, tr.doc.type.schema.nodes['paragraph']!.create());
  return tr.setSelection(TextSelection.create(tr.doc, pos + 1));
}

/** Where the document changed, in its positions after the changes; a removal is a place with no width. */
function changedSpans(transactions: readonly Transaction[]): { from: number; to: number }[] {
  let spans: { from: number; to: number }[] = [];
  for (const tr of transactions) {
    for (const map of tr.mapping.maps) {
      spans = spans.map((span) => ({ from: map.map(span.from, -1), to: map.map(span.to, 1) }));
      map.forEach((_from, _to, from, to) => spans.push({ from, to }));
    }
  }
  return spans;
}

/**
 * The caret after a change that would else be left where the next letter costs something the change did not touch: in
 * a name, or over a whole block. A name keeps the caret when the change reached into it (it was typed into, pasted or
 * dropped there) or the caret was in it already. It happens after a table or a picture is pasted or deleted at the end
 * of a subchapter, when a picture that could not be stored is taken away, and with Undo and Redo, where the history
 * takes "near the end of the change", for a block put before a name that is the name.
 */
function offTheUntouched(
  transactions: readonly Transaction[],
  old: EditorState,
  state: EditorState,
  selection: Selection,
): Selection {
  const { doc } = state;
  const { $from } = selection;
  const name = $from.parent.type.name === 'heading' ? $from.parent : null;
  if (!name && !(selection instanceof NodeSelection)) return selection;
  const from = name ? $from.before() : selection.from;
  const to = name ? from + name.nodeSize : selection.to;
  const history = transactions.some(isHistoryTransaction);
  const spans = changedSpans(history ? transactions.filter(isHistoryTransaction) : transactions);
  // Before the name: the end of what is above it. A change under it (at its end at the earliest): after the name.
  const under = spans.length > 0 && spans.every((span) => span.from >= to - 1);
  if (name) {
    const bid = String(name.attrs['bid']);
    if (history) {
      // Changed, or not there before.
      const was = old.doc.content.content.find((node) => node.type.name === 'heading' && node.attrs['bid'] === bid);
      if (!was?.eq(name)) return selection;
      const undone = redoDepth(state) > redoDepth(old);
      if (undone && partsKey.getState(state)?.stood.some((at) => at.bid === bid && at.doc.eq(doc))) return selection;
    } else {
      // By where the change happened, not by the id: a pasted copy still has the original's. Past the name's opening:
      // a change that only closes what was above it around the name is not in it; a deletion at the start of its text
      // is a place with no width there, and counts.
      const inName = (a: number, b: number) => a <= to - 1 && (b > from + 1 || (a === b && b === from + 1));
      if (spans.some((span) => inName(span.from, span.to))) return selection;
      // The caret was in it (by its place: a split gives a name a new id).
      let at: number | null = old.selection.$from.parent.type.name === 'heading' ? old.selection.from : null;
      for (const tr of transactions) {
        const next = at === null ? null : tr.mapping.mapResult(at);
        at = next && !next.deleted ? next.pos : null;
      }
      if (at !== null && at > from && at < to) return selection;
    }
  } else {
    if (spans.some((span) => span.from < to && span.to > from)) return selection;
    const was = old.selection;
    if (!history && was instanceof NodeSelection && was.node === (selection as NodeSelection).node) return selection;
  }
  const at = under ? Math.max(to, spans[0]!.to) : from;
  const near = EndLine.at(doc, at);
  if (near.$from.parent.type.name !== 'heading') return near;
  return Selection.findFrom(doc.resolve(at), 1, true) ?? near;
}

/**
 * The caret kept in its block when a step of the history gave that block only another level or kind (Redo of a name's
 * level): the history would put it after the change, out of the block.
 */
function sameText(old: EditorState, doc: PmNode): Selection | null {
  const { $from, anchor, head } = old.selection;
  if (!(old.selection instanceof TextSelection) || $from.depth === 0 || $from.before() >= doc.content.size) return null;
  const was = $from.parent;
  const node = doc.nodeAt($from.before());
  if (!node?.isTextblock || node.sameMarkup(was) || !node.content.eq(was.content)) return null;
  return node.attrs['bid'] === was.attrs['bid'] ? TextSelection.create(doc, anchor, head) : null;
}

/** Undo and redo: by subchapter to the part that changed, and never left where typing would change something else. */
function afterHistory(transactions: readonly Transaction[], old: EditorState, state: EditorState): Transaction | null {
  const kept = sameText(old, state.doc);
  if (kept) return state.tr.setSelection(kept).setMeta(partsKey, { move: true } satisfies PartsMeta);
  const toPart = partsKey.getState(state)?.on ? toTheChange(transactions, state)?.selection : undefined;
  const selection = offTheUntouched(transactions, old, state, toPart ?? state.selection);
  if (selection.eq(state.selection)) return null;
  return state.tr.setSelection(selection).setMeta(partsKey, { move: true } satisfies PartsMeta);
}

/** An edit of the author's own: the same, with no move to another part. */
function afterEdit(transactions: readonly Transaction[], old: EditorState, state: EditorState): Transaction | null {
  const selection = offTheUntouched(transactions, old, state, state.selection);
  return selection.eq(state.selection) ? null : state.tr.setSelection(selection).scrollIntoView();
}

/** From where to where the document changed, in its positions after the changes. */
function changedRange(transactions: readonly Transaction[]): { from: number; to: number } | null {
  let range: { from: number; to: number } | null = null;
  for (const tr of transactions) {
    for (const map of tr.mapping.maps) {
      if (range) range = { from: map.map(range.from, -1), to: map.map(range.to, 1) };
      map.forEach((_from, _to, from, to) => {
        range = { from: Math.min(from, range?.from ?? from), to: Math.max(to, range?.to ?? to) };
      });
    }
  }
  return range;
}

/**
 * After undo and redo: the selection stands in the part that changed (redo may leave it after what it put back, in the
 * next one), and never over hidden blocks, where typing would be refused.
 */
function toTheChange(transactions: readonly Transaction[], state: EditorState): Transaction | null {
  const { selection, doc } = state;
  const part = shownPart(state);
  // A picture stored (or given up) meanwhile is no reason to move.
  const range = changedRange(transactions.filter(isHistoryTransaction));
  if (range && (range.from === range.to ? part.to < range.from : part.to <= range.from || part.from >= range.to)) {
    return state.tr.setSelection(Selection.near(doc.resolve(range.to), -1));
  }
  if (inside(selection, part)) return null;
  return state.tr.setSelection(Selection.near(doc.resolve(selection.from)));
}

/**
 * A picture from the dialog, the caret behind it so that typing goes on under it: at the text that followed the caret,
 * else on an empty line. One undo step takes it away.
 */
export function insertPicture(chain: ChainedCommands, state: EditorState, attrs: Record<string, unknown>) {
  const title = underTitle(state);
  return chain.command(({ tr }) => {
    const { schema } = tr.doc.type;
    const picture = schema.nodes['image']!.create(attrs);
    const { $from } = tr.selection;
    const followed = title === null && $from.parent.isTextblock && $from.parentOffset < $from.parent.content.size;
    // No marks of the text around: a picture has none, and it is looked for below.
    if (title === null) tr.replaceSelectionWith(picture, false);
    else tr.insert(title, picture);
    let after = 0;
    tr.doc.descendants((node, pos) => {
      if (node === picture) after = pos + node.nodeSize;
    });
    const next = tr.doc.nodeAt(after);
    const goesOn = followed
      ? next?.isTextblock
      : next?.type.name === 'paragraph' && (title !== null || next.content.size === 0);
    if (!goesOn) tr.insert(after, schema.nodes['paragraph']!.create());
    tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView();
    return true;
  });
}

/**
 * After an ordinary edit of the part shown before it: nothing is left above its heading (in the part before, out of
 * sight), and a selection that went on into the next part comes back, to an empty line after what was added.
 */
function keepInPart(old: EditorState, state: EditorState): Transaction | null {
  const part = shownPart(old);
  const { doc, tr } = { doc: state.doc, tr: state.tr };
  const first = old.doc.resolve(part.from).index(0);
  const after =
    old.doc.childCount - (part.to >= old.doc.content.size ? old.doc.childCount : old.doc.resolve(part.to).index(0));
  let start = 0;
  for (let i = 0; i < first; i++) start += doc.child(i).nodeSize;
  let end = doc.content.size;
  for (let i = 1; i <= after; i++) end -= doc.child(doc.childCount - i).nodeSize;
  let { selection } = state;
  if (part.key !== '') {
    const titles = partsOf(doc).filter((p) => p.key !== '' && p.from >= start && p.from < end);
    const at = titles[0]?.from;
    if (at !== undefined && at > start && titles.some((p) => p.key === part.key)) {
      const size = doc.nodeAt(at)!.nodeSize;
      tr.delete(start, at).insert(start + size, doc.slice(start, at).content);
      const moved = (pos: number) =>
        pos < start || pos >= at + size ? pos : pos < at ? pos + size : pos - (at - start);
      // The line under what moves (before the name, so at `at` at the latest) goes with it.
      selection =
        selection instanceof EndLine && selection.from <= at
          ? EndLine.at(tr.doc, selection.from + size)
          : TextSelection.between(tr.doc.resolve(moved(selection.anchor)), tr.doc.resolve(moved(selection.head)));
      tr.setSelection(selection);
    }
  }
  // A table or a picture added as the last block gets an empty line after it: nothing below it is in sight to go to.
  const blocks = (within: PmNode, from: number, to: number) => {
    let count = 0;
    within.slice(from, to).content.forEach((node) => (count += endsHard(node) ? 1 : 0));
    return count;
  };
  const last = doc.resolve(end).nodeBefore;
  const was = old.doc.resolve(part.to).nodeBefore;
  const added =
    last !== null &&
    endsHard(last) &&
    !(was && last.eq(was)) &&
    blocks(doc, start, end) > blocks(old.doc, part.from, part.to);
  if (added || selection.from >= end) return lineAt(tr, tr.mapping.map(end, -1)).scrollIntoView();
  if (selection.to > end) tr.setSelection(Selection.near(tr.doc.resolve(selection.from)));
  return tr.docChanged || tr.selectionSet ? tr : null;
}

/** Text that goes into the line with the caret, not blocks of its own. */
const isInline = (slice: Slice) => {
  const only = slice.content.childCount === 1 ? slice.content.firstChild! : null;
  return (
    slice.content.firstChild?.isInline === true || (!!only?.isTextblock && slice.openStart > 0 && slice.openEnd > 0)
  );
};

/** Blocks pasted or dropped into the heading go right under it, and the heading stays whole. */
function putUnderTitle(view: EditorView, at: number, slice: Slice, tr: Transaction) {
  tr.replace(at, at, new Slice(slice.content, 0, 0));
  const end = tr.mapping.maps.at(-1)!.map(at, 1);
  // The caret after what came: at its end, or on an empty line under a table or a picture.
  if (!endsHard(slice.content.lastChild!)) tr.setSelection(Selection.near(tr.doc.resolve(end), -1));
  else lineAt(tr, end);
  view.dispatch(tr.scrollIntoView());
}

const isMac = () => /Mac|iP(hone|ad|od)/.test(navigator.platform);

/** The keys of a shortcut by their places; "Mod" is Cmd on a Mac and Ctrl elsewhere. */
function shortcut(event: KeyboardEvent): string {
  const mod = isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return [mod && 'Mod', event.altKey && 'Alt', event.shiftKey && 'Shift', event.code].filter(Boolean).join('-');
}

/** The formatting shortcuts the editor has: only these make the line. */
const FORMATS = new Set([
  ...['KeyB', 'KeyI', 'KeyU', 'KeyE', 'Shift-KeyS', 'Shift-KeyB', 'Shift-Digit7', 'Shift-Digit8', 'Alt-KeyC'].map(
    (key) => `Mod-${key}`,
  ),
  ...[0, 1, 2, 3, 4].map((level) => `Mod-Alt-Digit${level}`),
]);

/**
 * Whether a key pressed on the line goes on. A jump, a selection or a forward deletion from there would reach the name
 * below, so of the keys that move or delete only the plain arrows and Backspace do; typing, Enter and the commands of
 * the browser and the page do too.
 */
function passesOnLine(event: KeyboardEvent): boolean {
  const { key, code, ctrlKey, metaKey, altKey, shiftKey } = event;
  if (/^(Delete|Home|End|PageUp|PageDown)$/.test(key)) return false;
  if (key.startsWith('Arrow') || key === 'Backspace') return !ctrlKey && !metaKey && !altKey && !shiftKey;
  // Ctrl with Alt is how AltGr types characters on Windows.
  if (key.length > 1 || (!ctrlKey && !metaKey) || (!isMac() && altKey)) return true;
  // A Mac's text keys of Ctrl move and delete (Ctrl+D, Ctrl+K...); "select all" would take the whole chapter.
  if (isMac() && !metaKey) return !/^Key[ABDEFHKNOPTV]$/.test(code);
  return shortcut(event) !== 'Mod-KeyA';
}

const TAP_MS = 500;
const TAP_PX = 10;

export function partsPlugin(on = false, onRefused: () => void = () => undefined) {
  // Where and when one finger went down: a tap, not a scroll. ProseMirror takes no mouse events just after a touch.
  let touched: { x: number; y: number; at: number } | null = null;
  // Ends what a press for the browser's menu began (selectNothing).
  let allowSelect = () => {};
  return new Plugin<PartsState>({
    key: partsKey,
    state: {
      init: (_config, state) => stateFor(on, state),
      apply: (tr, value, old, state) => {
        const { parent } = old.selection.$from;
        const stood =
          isAuthors(tr) && parent.type.name === 'heading'
            ? [{ doc: old.doc, bid: String(parent.attrs['bid']) }, ...value.stood].slice(0, STOOD_KEPT)
            : value.stood;
        const next = (tr.getMeta(partsKey) as PartsMeta | undefined)?.on ?? value.on;
        if (!next)
          return value.on ? stateFor(false, state, stood) : stood === value.stood ? value : { ...value, stood };
        const part = shownPart(state);
        if (value.on && !tr.docChanged && value.part?.from === part.from && value.part.to === part.to) return value;
        return stateFor(true, state, stood);
      },
    },
    filterTransaction: (tr, state) => {
      if (!partsKey.getState(state)?.on || !tr.docChanged) return true;
      // Undo, the lists' own moves and what the editor does by itself (ids, a picture just stored) go anywhere.
      if (isHistoryTransaction(tr) || tr.getMeta(partsKey) || tr.getMeta('appendedTransaction')) return true;
      // Asked before ProseMirror marks it as appended.
      if (tr.getMeta('addToHistory') === false || tr.getMeta(BLOCK_IDS_META)) return true;
      const kept = keptOutside(state.doc, tr.doc, shownPart(state));
      if (!kept) onRefused();
      return kept;
    },
    // A caret or a selection that walks past the edge (arrows, Shift, a phone's "select all") stays in its part.
    appendTransaction: (transactions, old, state) => {
      if (transactions.some(isHistoryTransaction)) return afterHistory(transactions, old, state);
      if (transactions.some((tr) => tr.getMeta(partsKey) || tr.getMeta(PASTED_BEFORE))) return null;
      const on = partsKey.getState(state)?.on;
      if (transactions.some((tr) => tr.docChanged)) {
        // What the editor does by itself: a picture taken away must not leave the caret in a name either.
        if (!transactions.some(isAuthors))
          return (on ? toTheChange(transactions, state) : null) ?? afterEdit(transactions, old, state);
        return (on ? keepInPart(old, state) : null) ?? afterEdit(transactions, old, state);
      }
      if (!on || !transactions.some((tr) => tr.selectionSet)) return null;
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
      handleTextInput: (view, _from, _to, text) => {
        if (!(view.state.selection instanceof EndLine)) return false;
        view.dispatch(lineAt(view.state.tr, view.state.selection.from).insertText(text).scrollIntoView());
        return true;
      },
      handleKeyDown: (view, event) => {
        const { selection } = view.state;
        if (selection instanceof EndLine) {
          if (FORMATS.has(shortcut(event))) {
            // The line is made first, and the shortcut then applies to it.
            writeEndLine(view);
            return false;
          }
          if (!passesOnLine(event)) return true;
          // Back to the block above; with Backspace when it is text (a picture or a table it selects).
          const above = selection.$from.nodeBefore;
          const toText = event.key === 'Backspace' && !!above && !isShut(above);
          if (toText || event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
            const back = Selection.findFrom(selection.$from, -1);
            if (back) view.dispatch(view.state.tr.setSelection(back).scrollIntoView());
            return true;
          }
          return false;
        }
        if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
        return (event.key === 'ArrowDown' || event.key === 'ArrowRight') && ontoEndLine(view, event.key);
      },
      handleDOMEvents: {
        cut: cutParts,
        // The line has no place in the DOM's selection: one left from before would be read back, into the heading.
        // Back and Forward of the browser on Windows and Linux: kept from ProseMirror, which would move the caret
        // (Right, into the name) and take the key.
        keydown: (view, event) =>
          view.state.selection instanceof EndLine &&
          !isMac() &&
          event.altKey &&
          !event.ctrlKey &&
          !event.metaKey &&
          /^Arrow(Left|Right)$/.test(event.key),
        focus: (view) => {
          if (view.state.selection instanceof EndLine) view.focus();
          return false;
        },
        // Decided as the button goes down: ProseMirror's own press puts the caret into the name below at once (by
        // subchapter that shows the next one), before any click handler.
        mousedown: (view, event) => {
          // A press for the browser's menu (the menu still opens).
          const menu = event.button === 2 || (isMac() && event.ctrlKey && event.button === 0);
          if (event.target !== view.dom || (event.button !== 0 && !menu)) return false;
          if (!toEndLine(view, event.clientY)) return false;
          event.preventDefault();
          if (menu) allowSelect = selectNothing(view.dom.ownerDocument);
          else dragFromEndLine(view, event);
          return true;
        },
        touchstart: (_view, event) => {
          const finger = event.touches.length === 1 ? event.touches[0]! : null;
          touched = finger ? { x: finger.clientX, y: finger.clientY, at: Date.now() } : null;
          return false;
        },
        touchend: (view, event) => {
          const from = touched;
          const finger = event.changedTouches[0];
          touched = null;
          if (!from || !finger || event.target !== view.dom || Date.now() - from.at > TAP_MS) return false;
          if (Math.hypot(finger.clientX - from.x, finger.clientY - from.y) > TAP_PX) return false;
          if (!toEndLine(view, finger.clientY)) return false;
          // The browser's own caret for this tap would land in the heading below.
          event.preventDefault();
          return true;
        },
      },
      handlePaste: (view, _event, slice) => {
        const { selection } = view.state;
        if (slice.size > 0 && !isInline(slice) && hasTitle(slice) && putBeforeTitle(view, slice)) return true;
        if (slice.size > 0 && selection instanceof EndLine) {
          putOnEndLine(view, slice);
          return true;
        }
        const at = underTitle(view.state);
        if (at === null || slice.size === 0 || isInline(slice)) return false;
        const tr = view.state.tr;
        if (selection.to > at) tr.delete(at, selection.to);
        putUnderTitle(view, at, slice, tr);
        return true;
      },
      handleDrop: (view, event, slice, moved) => {
        const drop = view.posAtCoords({ left: event.clientX, top: event.clientY });
        const at = drop && underTitle(view.state, drop.pos);
        if (at == null || slice.size === 0 || isInline(slice)) return false;
        event.preventDefault();
        const tr = view.state.tr;
        // As ProseMirror moves it: the dragged node itself, which need not be the selection.
        const { node } = (view.dragging ?? {}) as { node?: NodeSelection };
        if (moved && node) node.replace(tr);
        else if (moved) tr.deleteSelection();
        const to = tr.mapping.map(at, -1);
        const only = slice.content.childCount === 1 ? slice.content.firstChild! : null;
        if (only && endsHard(only) && slice.openStart === 0) {
          // A picture stays selected where it landed, with no empty line made for the caret.
          tr.insert(to, only);
          const landed = NodeSelection.isSelectable(only)
            ? NodeSelection.create(tr.doc, to)
            : Selection.near(tr.doc.resolve(to + 1));
          view.dispatch(tr.setSelection(landed).scrollIntoView());
        } else putUnderTitle(view, to, slice, tr);
        return true;
      },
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
      return {
        // Without the focus ProseMirror does not move the browser's selection, and a press where the editor's own
        // selection already is writes nothing either. One left in a block hidden now (another subchapter shown from
        // the list) would take the typing there; one left from the line, which it cannot hold, into the name below.
        update: (_view, before) => {
          if (view.hasFocus()) return;
          const dom = view.dom.ownerDocument.getSelection();
          const node = dom?.anchorNode;
          if (!node || !view.dom.contains(node)) return;
          const leftLine = before.selection instanceof EndLine && !(view.state.selection instanceof EndLine);
          const element = node instanceof Element ? node : node.parentElement;
          if (leftLine || element?.closest('[hidden]')) dom.removeAllRanges();
        },
        destroy: () => {
          // The listeners are on the document, which outlives the editor.
          allowSelect();
          view.dom.removeEventListener('beforematch', found);
        },
      };
    },
  });
}

export const Parts = Extension.create<{ onRefused: () => void }>({
  name: 'parts',
  // Before the editor's own "select all" and "Enter".
  priority: 1000,
  addOptions: () => ({ onRefused: () => undefined }),
  addProseMirrorPlugins() {
    return [partsPlugin(false, () => this.options.onRefused())];
  },
  addKeyboardShortcuts() {
    // The editor's own deletion would take the whole body and leave the caret in the subchapter's name.
    const empty = () => {
      const { state, view } = this.editor;
      if (!(state.selection instanceof BodySelection)) return false;
      view.dispatch(state.tr.deleteSelection().scrollIntoView());
      return true;
    };
    return {
      // At the start of the heading a new line would belong to the part before: it opens under the heading.
      Enter: () => {
        const { state, view } = this.editor;
        const at = underTitle(state);
        const { $from } = state.selection;
        if (at === null || $from.parentOffset > 0 || $from.parent.content.size === 0) return false;
        view.dispatch(lineAt(state.tr, at).scrollIntoView());
        return true;
      },
      Backspace: empty,
      // On an empty line above a name: the line goes and the caret stays at its place, on the line that is only drawn.
      // The editor's own deletion would move it to the end of the text above.
      Delete: () => {
        if (empty()) return true;
        const { state, view } = this.editor;
        const { $from, empty: collapsed } = state.selection;
        const line = collapsed && $from.depth === 1 && $from.parent.type.name === 'paragraph';
        if (!line || $from.parent.content.size > 0) return false;
        if (state.doc.maybeChild($from.index(0) + 1)?.type.name !== 'heading') return false;
        const tr = state.tr.delete($from.before(), $from.after());
        const there = new EndLine(tr.doc.resolve($from.before()));
        // A move of its own: nothing is to put the line back.
        view.dispatch(
          tr
            .setSelection(there)
            .setMeta(partsKey, { move: true } satisfies PartsMeta)
            .scrollIntoView(),
        );
        return true;
      },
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
  else if (on && !inside(selection, shownPart(view.state))) tr.setSelection(Selection.near(selection.$from));
  view.dispatch(tr.setMeta(partsKey, { on, move: true } satisfies PartsMeta));
}

/** The end of the part's heading, or the start of the introduction. */
const partStart = (doc: PmNode, part: Part) =>
  Selection.near(doc.resolve(part.key === '' ? part.from : bodyStart(doc, part) - 1), part.key === '' ? 1 : -1);

/** One undo step of its own that goes where it says. */
const listStep = (tr: Transaction) => closeHistory(tr).setMeta(partsKey, { move: true } satisfies PartsMeta);

/** A move or a deletion is a step of the history by itself: what is typed right after it does not join it. */
function dispatchAlone(view: EditorView, tr: Transaction) {
  view.dispatch(listStep(tr));
  view.dispatch(closeHistory(view.state.tr));
}

export function openPart(view: EditorView, part: Part) {
  view.dispatch(view.state.tr.setSelection(partStart(view.state.doc, part)).setMeta(partsKey, { move: true }));
}

/** The caret at the start of the part's text; one with none under its heading keeps it there. */
export function openBody(view: EditorView, part: Part) {
  const { doc, tr } = view.state;
  // Text only: a picture or a table first in the part is not to be selected, typing would replace it.
  const found = TextSelection.findFrom(doc.resolve(bodyStart(doc, part)), 1, true);
  if (found && found.from < part.to) view.dispatch(tr.setSelection(found).setMeta(partsKey, { move: true }));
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

/** Puts a subchapter at another place among the subchapters; the introduction stays first. */
export function movePartTo(view: EditorView, key: string, to: number) {
  const { state } = view;
  const titled = partsOf(state.doc).filter((part) => part.key !== '');
  const index = titled.findIndex((part) => part.key === key);
  const part = titled[index];
  const other = titled[to];
  if (!part || !other || to === index) return;
  const content = state.doc.slice(part.from, part.to).content;
  const at = to < index ? other.from : other.to - (part.to - part.from);
  const tr = state.tr.delete(part.from, part.to).insert(at, content);
  // The shown subchapter stays shown; another one is moved without being opened.
  if (shownPart(state).key === key) tr.setSelection(partStart(tr.doc, { ...part, from: at, to: at + content.size }));
  dispatchAlone(view, tr);
}

/** One step up or down. */
export function movePart(view: EditorView, key: string, by: -1 | 1) {
  const titled = partsOf(view.state.doc).filter((part) => part.key !== '');
  movePartTo(view, key, titled.findIndex((part) => part.key === key) + by);
}

/** Deletes a subchapter with everything in it; the shown one gives way to the one before (or what took its place). */
export function deletePart(view: EditorView, key: string) {
  const { state } = view;
  const parts = partsOf(state.doc);
  const index = parts.findIndex((part) => part.key === key);
  const part = parts[index];
  if (!part) return;
  const tr = state.tr.delete(part.from, part.to);
  const left = partsOf(tr.doc);
  const next = left[Math.max(index - 1, 0)] ?? left[0];
  // Of the shown subchapter only: one deleted from the list leaves the shown one open.
  if (next && shownPart(state).key === key) tr.setSelection(partStart(tr.doc, next));
  dispatchAlone(view, tr);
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
