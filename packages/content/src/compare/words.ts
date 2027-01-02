// The difference of one text by words. Punctuation is a word of its own; a letter keeps its combining marks.
import { parseInline, type AreaRef, type FormatTag, type InlineNode } from '@mish/content';
import { commonPairs } from './align.js';
import type { Piece, Segment, SegmentKind, TextDiff } from './types.js';

interface Style {
  readonly from: number;
  readonly format: readonly FormatTag[];
  readonly link: string | null;
}

export interface Token extends Piece {
  /** Format and link letter by letter, for a word that is only partly bold. */
  readonly formatKey: string;
  readonly linkKey: string;
}

const TOKEN =
  /(\s+)|((?:[\p{L}\p{N}_]\p{M}*)+)|(\p{Regional_Indicator}{2}|\P{White_Space}(?:\p{M}|\p{Emoji_Modifier}|\u200d\P{White_Space})*)/gu;
const WORD = /[\p{L}\p{N}]/u;
const NO_FORMAT: readonly FormatTag[] = [];

const areaTarget = ({ modelId, textureId, areaId }: AreaRef) => `area:${modelId}/${textureId}/${areaId}`;

function flatten(nodes: readonly InlineNode[], style: Omit<Style, 'from'>, out: { text: string; styles: Style[] }) {
  for (const node of nodes) {
    if (node.kind === 'text' || node.kind === 'br') {
      out.styles.push({ from: out.text.length, ...style });
      out.text += node.kind === 'text' ? node.text : '\n';
    } else if (node.kind === 'format') {
      const format = style.format.includes(node.tag) ? style.format : [...style.format, node.tag].sort();
      flatten(node.children, { ...style, format }, out);
    } else {
      flatten(node.children, { ...style, link: node.kind === 'link' ? node.href : areaTarget(node.area) }, out);
    }
  }
}

/** The styles over `[start, end)`, as runs relative to the word. */
function stylesOf(styles: readonly Style[], first: number, start: number, end: number) {
  const format = new Set<FormatTag>();
  let link: string | null = null;
  let formatKey = '';
  let linkKey = '';
  let lastFormat: string | undefined;
  let lastLink: string | null | undefined;
  for (let i = first; i < styles.length && styles[i]!.from < end; i += 1) {
    const style = styles[i]!;
    const offset = Math.max(style.from - start, 0);
    style.format.forEach((f) => format.add(f));
    link ??= style.link;
    const tags = style.format.join();
    if (tags !== lastFormat) formatKey += `${offset}:${tags};`;
    if (style.link !== lastLink) linkKey += `${offset}:${style.link ?? ''};`;
    lastFormat = tags;
    lastLink = style.link;
  }
  return { format: format.size ? [...format].sort() : NO_FORMAT, link, formatKey, linkKey };
}

/** Words of inline HTML (`html`), or of plain text such as an image's alt. */
export function tokens(source: string, html: boolean): Token[] {
  const flat = { text: '', styles: [] as Style[] };
  if (html) flatten(parseInline(source), { format: NO_FORMAT, link: null }, flat);
  else {
    flat.text = source;
    flat.styles.push({ from: 0, format: NO_FORMAT, link: null });
  }
  const out: Token[] = [];
  let space = '';
  let style = 0;
  for (const match of flat.text.matchAll(TOKEN)) {
    const [text, blank] = match;
    // A line break is kept as a word of its own: it is a change a reader sees.
    if (blank !== undefined && !blank.includes('\n')) {
      space = blank;
      continue;
    }
    const start = match.index;
    while (style + 1 < flat.styles.length && flat.styles[style + 1]!.from <= start) style += 1;
    out.push({ text, space, ...stylesOf(flat.styles, style, start, start + text.length) });
    space = '';
  }
  return out;
}

/** Lines of code: whitespace is part of the text. */
export const lines = (source: string): Token[] =>
  source === ''
    ? []
    : source.split('\n').map((text) => ({ text, space: '', format: [], link: null, formatKey: '', linkKey: '' }));

type Step = [kind: SegmentKind, older: Token | null, newer: Token | null];

function steps(a: readonly Token[], b: readonly Token[]): Step[] {
  const out: Step[] = [];
  let i = 0;
  let j = 0;
  const upTo = (x: number, y: number) => {
    while (i < x) out.push(['removed', a[i++]!, null]);
    while (j < y) out.push(['added', null, b[j++]!]);
  };
  for (const [x, y] of commonPairs(
    a.map((t) => t.text),
    b.map((t) => t.text),
  )) {
    upTo(x, y);
    const p = a[i++]!;
    const q = b[j++]!;
    const kind = p.linkKey !== q.linkKey ? 'link' : p.formatKey !== q.formatKey ? 'format' : 'same';
    out.push([kind, p, q]);
  }
  upTo(a.length, b.length);
  return out;
}

const isEdit = (step: Step | undefined) => step?.[0] === 'added' || step?.[0] === 'removed';

/** A short word left alone between two changes joins them, so the text is not chopped up. */
function joinShortWords(all: readonly Step[]): Step[] {
  return all.flatMap((step, i): Step[] => {
    const [kind, p, q] = step;
    const alone = kind === 'same' && p!.text.length <= 3 && WORD.test(p!.text);
    if (!alone || !isEdit(all[i - 1]) || !isEdit(all[i + 1])) return [step];
    return [
      ['removed', p, null],
      ['added', null, q],
    ];
  });
}

const piece = ({ text, space, format, link }: Token): Piece => ({ text, space, format, link });

/** Neighbouring steps of one kind; inside a changed place all removed words come before all added ones. */
function segments(all: readonly Step[]): Segment[] {
  const out: Segment[] = [];
  let removed: Piece[] = [];
  let added: Piece[] = [];
  const open: { kind: SegmentKind | null; older: Piece[]; newer: Piece[] } = { kind: null, older: [], newer: [] };
  const flush = () => {
    if (removed.length) out.push({ kind: 'removed', older: removed, newer: [] });
    if (added.length) out.push({ kind: 'added', older: [], newer: added });
    removed = [];
    added = [];
  };
  for (const [kind, p, q] of all) {
    if (kind === 'removed' || kind === 'added') {
      open.kind = null;
      if (p) removed.push(piece(p));
      if (q) added.push(piece(q));
      continue;
    }
    flush();
    if (open.kind !== kind) {
      Object.assign(open, { kind, older: [], newer: [] });
      out.push({ kind, older: open.older, newer: open.newer });
    }
    open.older.push(piece(p!));
    open.newer.push(piece(q!));
  }
  flush();
  return out;
}

export const countWords = (pieces: readonly Piece[]): number =>
  pieces.reduce((n, t) => n + (WORD.test(t.text) ? 1 : 0), 0);

export function diffTokens(a: readonly Token[], b: readonly Token[]): TextDiff {
  const out = segments(joinShortWords(steps(a, b)));
  let shared = 0;
  let wordsAdded = 0;
  let wordsRemoved = 0;
  for (const segment of out) {
    if (segment.kind === 'added') wordsAdded += countWords(segment.newer);
    else if (segment.kind === 'removed') wordsRemoved += countWords(segment.older);
    else shared += countWords(segment.older);
  }
  const total = 2 * shared + wordsAdded + wordsRemoved;
  // A text only added or only removed is not a rewrite.
  const rewritten = shared + wordsRemoved > 0 && shared + wordsAdded > 0 && 4 * shared < total;
  return { segments: out, rewritten, wordsAdded, wordsRemoved };
}

export const diffInline = (older: string, newer: string): TextDiff =>
  diffTokens(tokens(older, true), tokens(newer, true));
