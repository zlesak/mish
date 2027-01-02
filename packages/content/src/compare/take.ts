// "Take the older": puts the older state of one block, subchapter, the name or everything into a draft. Pure: the draft
// given is left as it is. The draft is the newer state of the diff, possibly with some takes already applied and edited
// since.
//
// A take rewrites only blocks the diff calls changed, removed or added; a block that only moved keeps what the draft
// says. Models and main areas stay only under level-1 headings, as a saved chapter requires:
// - a block take that leaves a heading no longer level 1 (or removes it) drops its model and main area;
// - a block take that makes a heading level 1 again brings the older model and main area back;
// - a block take of a heading that is level 1 on both sides leaves them as they are (take the subchapter for them).
import { blockKeys, isSubchapterHeader } from './blocks.js';
import type { BlockEntry, ChapterDiff, CompareSide, SubchapterEntry } from './types.js';
import { fields, list, str } from './value.js';

export type TakeTarget =
  | { readonly kind: 'block'; readonly id: string }
  | { readonly kind: 'subchapter'; readonly id: string | null }
  | { readonly kind: 'name' };

interface Draft {
  readonly blocks: unknown[];
  readonly keys: string[];
}

const remove = (draft: Draft, at: number) => {
  draft.blocks.splice(at, 1);
  draft.keys.splice(at, 1);
};
const find = (draft: Draft, entry: BlockEntry): number => {
  const at = entry.newerId === null ? -1 : draft.keys.indexOf(entry.newerId);
  return at >= 0 || entry.olderId === null ? at : draft.keys.indexOf(entry.olderId);
};

/**
 * Where the older block `entry` belongs: after the nearest block that preceded it in the older state and is in its
 * place, that is, between the same blocks that never move.
 */
function placeFor(draft: Draft, byOlder: readonly BlockEntry[], entry: BlockEntry): number {
  const positions = new Map(draft.keys.map((key, at) => [key, at]));
  const at = (e: BlockEntry) => positions.get(e.newerId ?? '') ?? positions.get(e.olderId ?? '');
  const stableAt = (from: number, step: 1 | -1): number | undefined => {
    for (let i = from; i >= 0 && i < byOlder.length; i += step) {
      const position = byOlder[i]!.stable ? at(byOlder[i]!) : undefined;
      if (position !== undefined) return position;
    }
    return undefined;
  };
  const floor = stableAt(entry.olderIndex! - 1, -1) ?? -1;
  const ceiling = stableAt(entry.olderIndex! + 1, 1) ?? draft.keys.length;
  for (let i = entry.olderIndex! - 1; i >= 0; i -= 1) {
    const position = at(byOlder[i]!);
    if (position === undefined) continue;
    if (position === floor || (position > floor && position < ceiling)) return position + 1;
  }
  return 0;
}

/** `whole`: its subchapter is taken, so a block that travels with it goes back too. */
function takeEntry(draft: Draft, byOlder: readonly BlockEntry[], entry: BlockEntry, whole: boolean): void {
  let at = find(draft, entry);
  if (entry.olderId === null) {
    if (at >= 0) remove(draft, at);
    return;
  }
  const rewrites = entry.status === 'changed' || entry.status === 'removed';
  const stays = entry.stable || (entry.withSubchapter && !whole);
  if (at >= 0 && stays) {
    if (rewrites) {
      draft.blocks[at] = entry.older;
      draft.keys[at] = entry.olderId;
    }
    return;
  }
  // A block that was only moved and is gone from the draft stays gone.
  if (at < 0 && !rewrites) return;
  const value = rewrites ? entry.older : draft.blocks[at];
  const key = rewrites ? entry.olderId : draft.keys[at]!;
  if (at >= 0) remove(draft, at);
  at = placeFor(draft, byOlder, entry);
  draft.blocks.splice(at, 0, value);
  draft.keys.splice(at, 0, key);
}

function takeBlocks(
  diff: ChapterDiff,
  side: CompareSide,
  wanted: (entry: BlockEntry) => boolean,
  whole: boolean,
): CompareSide {
  const byOlder: BlockEntry[] = [];
  for (const entry of diff.blocks) if (entry.olderIndex !== null) byOlder[entry.olderIndex] = entry;
  const added = diff.blocks.filter((entry) => entry.olderId === null);
  const blocks = [...list(fields(side.content)['blocks'])];
  const draft: Draft = { blocks, keys: blockKeys(blocks) };
  for (const entry of [...byOlder, ...added]) if (wanted(entry)) takeEntry(draft, byOlder, entry, whole);
  const taken = { ...side, content: { ...fields(side.content), blocks: draft.blocks } };
  return renamed(diff, taken, (entry) => entry.status === 'changed' && wanted(entry));
}

/** A header that takes its older id back keeps its model and main area. */
function renamed(diff: ChapterDiff, side: CompareSide, wanted: (entry: BlockEntry) => boolean): CompareSide {
  const ids = new Map<string, string>();
  for (const entry of diff.blocks) {
    const { olderId, newerId } = entry;
    if (olderId !== null && newerId !== null && olderId !== newerId && wanted(entry)) ids.set(newerId, olderId);
  }
  if (ids.size === 0) return side;
  const { subchapterModels, mainAreas } = side;
  return {
    ...side,
    ...(subchapterModels && {
      subchapterModels: Object.fromEntries(
        Object.entries(subchapterModels).map(([id, model]) => [ids.get(id) ?? id, model]),
      ),
    }),
    ...(mainAreas && {
      mainAreas: mainAreas.map((area) => {
        const id = area.headingBlockId === null ? undefined : ids.get(area.headingBlockId);
        return id === undefined ? area : { ...area, headingBlockId: id };
      }),
    }),
  };
}

/** The ids of the level-1 headings of a document. */
const headingsOf = (side: CompareSide): ReadonlySet<string> =>
  new Set(
    list(fields(side.content)['blocks'])
      .filter(isSubchapterHeader)
      .map((block) => str(fields(block)['id'])),
  );

/** The older model and main area of a subchapter, under the id its heading has in the draft now. */
function takeSettings(side: CompareSide, s: SubchapterEntry): CompareSide {
  const headings = headingsOf(side);
  const own: (string | null)[] = s.id === null ? [null] : [s.olderId, s.newerId].filter((id) => id !== null);
  const heading = s.id === null ? null : own.find((id) => headings.has(id!));
  let out = side;
  if (s.model) {
    const models = Object.entries(side.subchapterModels ?? {}).filter(([id]) => !own.includes(id));
    if (typeof heading === 'string' && s.model.older !== null) models.push([heading, s.model.older]);
    out = { ...out, subchapterModels: Object.fromEntries(models) };
  }
  if (s.mainArea) {
    const areas = (side.mainAreas ?? []).filter((area) => !own.includes(area.headingBlockId));
    const { older } = s.mainArea;
    if (older && heading !== undefined) areas.push({ ...older, headingBlockId: heading });
    out = { ...out, mainAreas: areas };
  }
  return out;
}

/** Drops models and main areas that are not under a level-1 heading of the document (a save would refuse them). */
function underHeadings(side: CompareSide): CompareSide {
  const headings = headingsOf(side);
  const { subchapterModels, mainAreas } = side;
  return {
    ...side,
    ...(subchapterModels && {
      subchapterModels: Object.fromEntries(Object.entries(subchapterModels).filter(([id]) => headings.has(id))),
    }),
    ...(mainAreas && {
      mainAreas: mainAreas.filter((area) => area.headingBlockId === null || headings.has(area.headingBlockId)),
    }),
  };
}

function takeSubchapter(diff: ChapterDiff, side: CompareSide, id: string | null): CompareSide {
  const s = diff.subchapters.find((entry) => entry.id === id);
  if (!s) return side;
  const taken = takeBlocks(
    diff,
    side,
    (e) => (e.olderId !== null && e.olderSubchapter === id) || (e.newerId !== null && e.newerSubchapter === id),
    true,
  );
  return underHeadings(takeSettings(taken, s));
}

function takeBlock(diff: ChapterDiff, side: CompareSide, id: string): CompareSide {
  const entry = diff.blocks.find((block) => block.id === id);
  if (!entry) return side;
  let out = takeBlocks(diff, side, (block) => block === entry, false);
  // A heading the newer state no longer has as a subchapter brings its model and main area with it.
  for (const s of diff.subchapters) {
    if (s.newerId === null && s.olderId !== null && s.olderId === entry.olderId) out = takeSettings(out, s);
  }
  return underHeadings(out);
}

export function takeOlder(diff: ChapterDiff, draft: CompareSide, target: TakeTarget): CompareSide {
  switch (target.kind) {
    case 'name':
      return diff.name ? { ...draft, name: diff.name.older } : draft;
    case 'block':
      return takeBlock(diff, draft, target.id);
    case 'subchapter':
      return takeSubchapter(diff, draft, target.id);
  }
}

/** Everything older: the document exactly as it was, with the name, models and main areas that differ. */
export function takeAllOlder(diff: ChapterDiff, draft: CompareSide): CompareSide {
  const blocks: unknown[] = [];
  for (const entry of diff.blocks) if (entry.olderIndex !== null) blocks[entry.olderIndex] = entry.older;
  let out: CompareSide = renamed(diff, { ...draft, content: { ...diff.document.older, blocks } }, () => true);
  if (diff.name) out = { ...out, name: diff.name.older };
  for (const s of diff.subchapters) out = takeSettings(out, s);
  return underHeadings(out);
}
