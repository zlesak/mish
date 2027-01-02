// The comparison of two states of a chapter (CH-042). Pure and deterministic; swapping the sides mirrors the result.
import type { MainArea } from '@mish/content';
import { heaviestRun, tieBreak, WEIGHT } from './align.js';
import { pairBlocks, readBlocks, titleOf, type Block } from './blocks.js';
import type { BlockEntry, BlockStatus, ChapterDiff, CompareSide, SubchapterEntry } from './types.js';
import { fields } from './value.js';

interface Row {
  older?: Block;
  newer?: Block;
  id: string;
  olderSubchapter: string | null;
  newerSubchapter: string | null;
  stable: boolean;
  withSubchapter: boolean;
}

interface Section {
  readonly id: string | null;
  older?: Block | null;
  newer?: Block | null;
  moved: boolean;
}

const isHeaderOf = (block: Block | undefined) => block !== undefined && block.header === block.id;

/** The rows in newer order, then the removed ones; subchapters are named by their header's row. */
function pairRows(older: readonly Block[], newer: readonly Block[]): Row[] {
  const pairs = pairBlocks(older, newer);
  const rowOfOlder = new Map<Block, string>();
  pairs.forEach((pair, i) => pair && rowOfOlder.set(pair, newer[i]!.id));
  const rows: Row[] = newer.map((block, i) => row(block.id, pairs[i], block));
  for (const block of older) if (!rowOfOlder.has(block)) rows.push(row(block.id, block, undefined));
  // A subchapter continues when its header is a level-1 header on both sides.
  const newerHeaders = new Set(newer.filter(isHeaderOf).map((block) => block.id));
  const names = new Map<string, string>();
  for (const block of older) if (isHeaderOf(block)) names.set(block.id, rowOfOlder.get(block) ?? block.id);
  for (const r of rows) {
    const header = r.older?.header ?? null;
    if (header !== null) r.olderSubchapter = names.get(header)!;
    const own = r.newer?.header ?? null;
    r.newerSubchapter = own !== null && newerHeaders.has(own) ? own : null;
  }
  return rows;
}

const row = (id: string, older: Block | undefined, newer: Block | undefined): Row => ({
  id,
  older,
  newer,
  olderSubchapter: null,
  newerSubchapter: null,
  stable: false,
  withSubchapter: false,
});

const inBoth = (r: Row) => r.older !== undefined && r.newer !== undefined;
const ties = (r: Row) => tieBreak(r.older!.id, r.newer!.id);

/** Marks the subchapters that changed their order; the one with more shared blocks stays. */
function movedSubchapters(rows: readonly Row[], sections: Map<string | null, Section>, size: number): void {
  const shared = new Map<string | null, number>();
  for (const r of rows) {
    if (inBoth(r) && r.olderSubchapter === r.newerSubchapter) {
      shared.set(r.newerSubchapter, (shared.get(r.newerSubchapter) ?? 0) + 1);
    }
  }
  const both = [...sections.values()].filter((s) => s.id !== null && s.older && s.newer);
  both.sort((a, b) => a.newer!.index - b.newer!.index);
  const kept = heaviestRun(
    both.map((s) => ({
      older: s.older!.index,
      weight: (shared.get(s.id) ?? 1) * WEIGHT + tieBreak(s.older!.id, s.newer!.id),
    })),
    size,
  );
  both.forEach((s, i) => (s.moved = !kept.has(i)));
}

/** Which rows keep their place; blocks of a subchapter that stays weigh more than any number of others. */
function placeRows(rows: readonly Row[], sections: Map<string | null, Section>, size: number): void {
  const paired = rows.filter(inBoth);
  const heavy = paired.length + 1;
  const kept = heaviestRun(
    paired.map((r) => {
      const home = r.olderSubchapter === r.newerSubchapter && !sections.get(r.newerSubchapter)!.moved;
      return { older: r.older!.index, weight: (home ? heavy : 1) * WEIGHT + ties(r) };
    }),
    size,
  );
  paired.forEach((r, i) => (r.stable = kept.has(i)));
  for (const section of sections.values()) {
    if (!section.moved) continue;
    const own = paired.filter((r) => r.olderSubchapter === section.id && r.newerSubchapter === section.id);
    const inOrder = heaviestRun(
      own.map((r) => ({ older: r.older!.index, weight: WEIGHT + ties(r) })),
      size,
    );
    own.forEach((r, i) => (r.withSubchapter = !r.stable && inOrder.has(i)));
  }
}

/** The newer order; a removed block follows what stood before it. */
function readingOrder(rows: readonly Row[], older: readonly Block[]): Row[] {
  const byOlder = new Map(rows.filter((r) => r.older).map((r) => [r.older!, r]));
  const following = new Map<Row | null, Row[]>();
  let anchor: Row | null = null;
  for (const block of older) {
    const r = byOlder.get(block)!;
    if (!r.newer) {
      const queue = following.get(anchor);
      if (queue) queue.push(r);
      else following.set(anchor, [r]);
    } else if (r.stable) anchor = r;
  }
  const out = [...(following.get(null) ?? [])];
  for (const r of rows) {
    if (!r.newer) continue;
    out.push(r);
    for (const removed of following.get(r) ?? []) out.push(removed);
  }
  return out;
}

function entry(r: Row): BlockEntry {
  const { older, newer } = r;
  const moved = inBoth(r) && !r.stable && !r.withSubchapter;
  const status: BlockStatus = !older
    ? 'added'
    : !newer
      ? 'removed'
      : older.body !== newer.body
        ? 'changed'
        : moved
          ? 'moved'
          : 'unchanged';
  return {
    id: r.id,
    status,
    moved,
    withSubchapter: r.withSubchapter,
    stable: r.stable,
    older: older?.value,
    newer: newer?.value,
    olderId: older?.id ?? null,
    newerId: newer?.id ?? null,
    olderIndex: older?.index ?? null,
    newerIndex: newer?.index ?? null,
    olderSubchapter: r.olderSubchapter,
    newerSubchapter: r.newerSubchapter,
  };
}

function findSections(rows: readonly Row[]): Map<string | null, Section> {
  const sections = new Map<string | null, Section>([[null, { id: null, older: null, newer: null, moved: false }]]);
  const section = (id: string) => {
    let found = sections.get(id);
    if (!found) sections.set(id, (found = { id, moved: false }));
    return found;
  };
  for (const r of rows) {
    if (isHeaderOf(r.newer)) section(r.id).newer = r.newer;
    if (isHeaderOf(r.older)) section(r.olderSubchapter!).older = r.older;
  }
  return sections;
}

const areaOf = (side: CompareSide, header: string | null): MainArea | null =>
  side.mainAreas?.find((area) => area.headingBlockId === header) ?? null;
const modelOf = (side: CompareSide, header: string | null): string | null =>
  header !== null && side.subchapterModels && Object.hasOwn(side.subchapterModels, header)
    ? side.subchapterModels[header]!
    : null;

/** The subchapter's model and main area, only where both sides say them and they differ. */
function settings(older: CompareSide, newer: CompareSide, s: Section) {
  const has = (block: Block | null | undefined) => s.id === null || Boolean(block);
  const before = s.older?.id ?? null;
  const after = s.newer?.id ?? null;
  const model = {
    older: has(s.older) ? modelOf(older, before) : null,
    newer: has(s.newer) ? modelOf(newer, after) : null,
  };
  const area = {
    older: has(s.older) ? areaOf(older, before) : null,
    newer: has(s.newer) ? areaOf(newer, after) : null,
  };
  const areaKey = (a: MainArea | null) => (a ? `${a.textureId}/${a.areaId}` : '');
  return {
    ...(older.subchapterModels && newer.subchapterModels && model.older !== model.newer ? { model } : {}),
    ...(older.mainAreas && newer.mainAreas && areaKey(area.older) !== areaKey(area.newer) ? { mainArea: area } : {}),
  };
}

function subchapter(
  s: Section,
  shown: readonly BlockEntry[],
  touched: boolean,
  older: CompareSide,
  newer: CompareSide,
): SubchapterEntry {
  const counts = { changed: 0, added: 0, removed: 0, moved: 0 };
  for (const block of shown) {
    if (block.status !== 'unchanged') counts[block.status] += 1;
    if (block.status === 'changed' && block.moved) counts.moved += 1;
  }
  const own = settings(older, newer, s);
  const edited = touched || Object.keys(own).length > 0;
  const existed = s.id === null || Boolean(s.older);
  const exists = s.id === null || Boolean(s.newer);
  const status = !existed ? 'added' : !exists ? 'removed' : edited ? 'changed' : s.moved ? 'moved' : 'same';
  return {
    id: s.id,
    olderId: s.older?.id ?? null,
    newerId: s.newer?.id ?? null,
    status,
    moved: s.moved,
    title: {
      older: s.older ? titleOf(s.older.value) : null,
      newer: s.newer ? titleOf(s.newer.value) : null,
    },
    ...own,
    blockIds: shown.map((block) => block.id),
    counts,
  };
}

/** Subchapters in newer order, a removed one after what preceded it. */
function subchapterOrder(sections: Map<string | null, Section>): Section[] {
  const all = [...sections.values()];
  const out = all.filter((s) => s.id === null || s.newer);
  out.sort((a, b) => (a.newer?.index ?? -1) - (b.newer?.index ?? -1));
  const gone = all.filter((s) => s.id !== null && !s.newer).sort((a, b) => a.older!.index - b.older!.index);
  for (const s of gone) {
    let at = 0;
    out.forEach((other, i) => {
      if (other.older && other.older.index < s.older!.index) at = i;
    });
    out.splice(at + 1, 0, s);
  }
  return out;
}

const documentOf = (content: unknown): Readonly<Record<string, unknown>> => {
  const { blocks: _, ...rest } = fields(content);
  return rest;
};

export function compareChapters(older: CompareSide, newer: CompareSide): ChapterDiff {
  const before = readBlocks(older.content);
  const after = readBlocks(newer.content);
  const size = before.length;
  const rows = pairRows(before, after);
  const sections = findSections(rows);
  movedSubchapters(rows, sections, size);
  placeRows(rows, sections, size);
  const blocks = readingOrder(rows, before).map(entry);
  const shown = new Map<string | null, BlockEntry[]>();
  // A changed block that left one subchapter for another is a change of both.
  const touched = new Set<string | null>();
  for (const block of blocks) {
    if (block.status !== 'unchanged') {
      if (block.olderId !== null) touched.add(block.olderSubchapter);
      if (block.newerId !== null) touched.add(block.newerSubchapter);
    }
    const id = block.newerId === null ? block.olderSubchapter : block.newerSubchapter;
    const own = shown.get(id);
    if (own) own.push(block);
    else shown.set(id, [block]);
  }
  // The chapter's own data, each only where both sides say it and they differ.
  const changed = (key: 'name' | 'description' | 'mainModelId') => {
    const before = older[key];
    const after = newer[key];
    return before !== undefined && after !== undefined && before !== after
      ? { older: before, newer: after }
      : undefined;
  };
  const name = changed('name');
  const description = changed('description');
  const mainModel = changed('mainModelId');
  return {
    ...(name ? { name } : {}),
    ...(description ? { description } : {}),
    ...(mainModel ? { mainModel } : {}),
    blocks,
    subchapters: subchapterOrder(sections)
      .map((s) => subchapter(s, shown.get(s.id) ?? [], touched.has(s.id), older, newer))
      .filter((s) => s.id !== null || s.blockIds.length > 0 || s.status !== 'same'),
    document: { older: documentOf(older.content), newer: documentOf(newer.content) },
  };
}

/**
 * Whether the two states are the same in everything compared. Block ids are not: a block cut out and pasted back, or
 * imported again with the same text, is the same block.
 */
export const isSameChapter = (diff: ChapterDiff): boolean =>
  !diff.name &&
  !diff.description &&
  !diff.mainModel &&
  diff.subchapters.every((s) => s.status === 'same') &&
  diff.blocks.every((b) => b.status === 'unchanged');
