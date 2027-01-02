// What differs inside one pair of blocks. The costly part of the comparison: asked for the blocks on screen.
import { blockTexts } from '@mish/content';
import { alignParts, type Part } from './parts.js';
import type { BlockDetail, BlockEntry, ItemDiff, PartStatus, RowDiff, TextDiff } from './types.js';
import { canonical, dataOf, fields, list, str, type Fields } from './value.js';
import { diffInline, diffTokens, lines, tokens, type Token } from './words.js';

/** Items deeper than this are not read (the schema allows 8 levels). */
const MAX_LIST_DEPTH = 32;

interface Item {
  readonly content: string;
  readonly depth: number;
}

export function items(value: unknown, depth = 0, out: Item[] = []): Item[] {
  for (const item of list(value)) {
    if (typeof item === 'string') out.push({ content: item, depth });
    else {
      out.push({ content: str(fields(item)['content']), depth });
      if (depth < MAX_LIST_DEPTH) items(fields(item)['items'], depth + 1, out);
    }
  }
  return out;
}

const part = (key: string, html: readonly string[]): Part => ({
  key,
  words: () => html.flatMap((cell) => tokens(cell, true)),
});

const statusOf = (older: unknown, newer: unknown, equal: boolean): PartStatus =>
  older === null ? 'added' : newer === null ? 'removed' : equal ? 'same' : 'changed';

function listDiff(older: Fields, newer: Fields): ItemDiff[] {
  const a = items(older['items']);
  const b = items(newer['items']);
  const asPart = (item: Item) => part(`${item.depth}:${item.content}`, [item.content]);
  return alignParts(a.map(asPart), b.map(asPart)).map(([i, j]) => {
    const p = i === null ? null : a[i]!;
    const q = j === null ? null : b[j]!;
    return {
      status: statusOf(i, j, p?.content === q?.content && p?.depth === q?.depth),
      older: p && { index: i!, depth: p.depth },
      newer: q && { index: j!, depth: q.depth },
      text: diffInline(p?.content ?? '', q?.content ?? ''),
    };
  });
}

export const rows = (data: Fields): string[][] => list(data['content']).map((row) => list(row).map(str));

function tableDiff(older: Fields, newer: Fields): RowDiff[] {
  const a = rows(older);
  const b = rows(newer);
  const asPart = (row: string[]) => part(JSON.stringify(row), row);
  return alignParts(a.map(asPart), b.map(asPart)).map(([i, j]) => {
    const p = i === null ? [] : a[i]!;
    const q = j === null ? [] : b[j]!;
    return {
      status: statusOf(i, j, canonical(p) === canonical(q)),
      olderIndex: i,
      newerIndex: j,
      cells: Array.from({ length: Math.max(p.length, q.length) }, (_, column) =>
        diffInline(p[column] ?? '', q[column] ?? ''),
      ),
    };
  });
}

const textsOf = (detail: BlockDetail): readonly TextDiff[] => {
  switch (detail.kind) {
    case 'text':
      return detail.caption ? [detail.text, detail.caption] : [detail.text];
    case 'list':
      return detail.items.map((item) => item.text);
    case 'table':
      return [detail.caption, ...detail.rows.flatMap((row) => row.cells)];
    case 'image':
      return [detail.caption, detail.alt];
  }
};

/** The parts of `data` compared by words or by parts; any other difference is named in `fields`. */
const COMPARED: Readonly<Record<string, readonly string[]>> = {
  paragraph: ['text'],
  header: ['text'],
  quote: ['text', 'caption'],
  list: ['items'],
  table: ['content', 'caption'],
  code: ['code'],
  unconverted: ['text'],
  image: ['alt', 'caption'],
};

function otherFields(type: string, older: Fields, newer: Fields): string[] {
  const compared = Object.hasOwn(COMPARED, type) ? COMPARED[type]! : [];
  const names = new Set([...Object.keys(older), ...Object.keys(newer)]);
  return [...names]
    .filter((name) => !compared.includes(name) && canonical(older[name]) !== canonical(newer[name]))
    .sort();
}

const plain = (block: unknown): Token[] => tokens(blockTexts(block).join('\n'), false);

function content(type: string, older: unknown, newer: unknown): BlockDetail {
  const a = dataOf(older);
  const b = dataOf(newer);
  const base = { fields: otherFields(type, a, b), wordsAdded: 0, wordsRemoved: 0 };
  const inline = (name: string) => diffInline(str(a[name]), str(b[name]));
  switch (type) {
    case 'paragraph':
    case 'header':
      return { ...base, kind: 'text', text: inline('text') };
    case 'quote':
      return { ...base, kind: 'text', text: inline('text'), caption: inline('caption') };
    case 'list':
      return { ...base, kind: 'list', items: listDiff(a, b) };
    case 'table':
      return { ...base, kind: 'table', rows: tableDiff(a, b), caption: inline('caption') };
    case 'code':
      return { ...base, kind: 'text', text: diffTokens(lines(str(a['code'])), lines(str(b['code']))) };
    case 'image': {
      const alt = diffTokens(tokens(str(a['alt']), false), tokens(str(b['alt']), false));
      return { ...base, kind: 'image', caption: inline('caption'), alt };
    }
    default:
      return { ...base, kind: 'text', text: diffTokens(plain(older), plain(newer)) };
  }
}

/** A block turned into another type: the old text as a whole, then the new one. */
function replaced(older: unknown, newer: unknown): BlockDetail {
  const removed = diffTokens(plain(older), []);
  const added = diffTokens([], plain(newer));
  const text: TextDiff = {
    segments: [...removed.segments, ...added.segments],
    rewritten: true,
    wordsAdded: added.wordsAdded,
    wordsRemoved: removed.wordsRemoved,
  };
  return { fields: ['type'], wordsAdded: 0, wordsRemoved: 0, kind: 'text', text };
}

const marks = (detail: BlockDetail) =>
  detail.fields.length > 0 ||
  textsOf(detail).some((text) => text.segments.some((segment) => segment.kind !== 'same')) ||
  (detail.kind === 'table' && detail.rows.some((row) => row.status === 'added' || row.status === 'removed')) ||
  (detail.kind === 'list' && detail.items.some((item) => item.status === 'added' || item.status === 'removed'));

/**
 * A difference that no word shows (whitespace, an empty cell, a setting of the block) is named by what holds it, so a
 * changed block never looks the same on both sides.
 */
function unmarked(older: unknown, newer: unknown): string[] {
  const a = dataOf(older);
  const b = dataOf(newer);
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((name) => canonical(a[name]) !== canonical(b[name]))
    .sort();
  return names.length ? names : ['block'];
}

/** For an added or removed block the other side is empty, so everything in it is added or removed. */
export function blockDetail(entry: Pick<BlockEntry, 'older' | 'newer' | 'status'>): BlockDetail {
  const older = entry.status === 'added' ? undefined : entry.older;
  const newer = entry.status === 'removed' ? undefined : entry.newer;
  const typeOf = (block: unknown) => str(fields(block)['type']);
  const both = entry.status !== 'added' && entry.status !== 'removed';
  const detail =
    both && typeOf(older) !== typeOf(newer)
      ? replaced(older, newer)
      : content(typeOf(entry.status === 'removed' ? older : newer), older, newer);
  const texts = textsOf(detail);
  return {
    ...detail,
    fields: !both ? [] : entry.status === 'changed' && !marks(detail) ? unmarked(older, newer) : detail.fields,
    wordsAdded: texts.reduce((n, t) => n + t.wordsAdded, 0),
    wordsRemoved: texts.reduce((n, t) => n + t.wordsRemoved, 0),
  };
}
