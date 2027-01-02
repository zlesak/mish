// "Take the older": puts the older state of one block, subchapter, the name or everything into a draft. Pure: the draft
// given is left as it is. The draft is the newer state of the diff, possibly with some takes already applied.
import type { MainArea, SubchapterModels } from '@mish/content';
import { blockKeys } from './blocks.js';
import type { BlockEntry, ChapterDiff, CompareSide, SubchapterEntry } from './types.js';
import { fields, list } from './value.js';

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

function takeEntry(draft: Draft, byOlder: readonly BlockEntry[], entry: BlockEntry): void {
  let at = find(draft, entry);
  if (entry.olderId === null) {
    if (at >= 0) remove(draft, at);
    return;
  }
  // A block that keeps its place is replaced where it is; any other goes where it was.
  if (at < 0 || !entry.stable) {
    if (at >= 0) remove(draft, at);
    at = placeFor(draft, byOlder, entry);
    draft.blocks.splice(at, 0, entry.older);
    draft.keys.splice(at, 0, entry.olderId);
    return;
  }
  draft.blocks[at] = entry.older;
  draft.keys[at] = entry.olderId;
}

function takeBlocks(diff: ChapterDiff, side: CompareSide, wanted: (entry: BlockEntry) => boolean): CompareSide {
  const byOlder: BlockEntry[] = [];
  for (const entry of diff.blocks) if (entry.olderIndex !== null) byOlder[entry.olderIndex] = entry;
  const blocks = [...list(fields(side.content)['blocks'])];
  const draft: Draft = { blocks, keys: blockKeys(blocks) };
  for (const entry of diff.blocks) if (entry.olderId === null && wanted(entry)) takeEntry(draft, byOlder, entry);
  for (const entry of byOlder) if (wanted(entry)) takeEntry(draft, byOlder, entry);
  return renamed(diff, { ...side, content: { ...fields(side.content), blocks: draft.blocks } }, wanted);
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

function takeModel(models: SubchapterModels, s: SubchapterEntry): SubchapterModels {
  const out = { ...models };
  for (const id of [s.newerId, s.olderId]) if (id !== null) delete out[id];
  if (s.olderId !== null && s.model!.older !== null) out[s.olderId] = s.model!.older;
  return out;
}

function takeArea(areas: readonly MainArea[], s: SubchapterEntry): MainArea[] {
  const headers: (string | null)[] = s.id === null ? [null] : [s.olderId, s.newerId].filter((id) => id !== null);
  const out = areas.filter((a) => !headers.includes(a.headingBlockId));
  const { older } = s.mainArea!;
  return older ? [...out, older] : out;
}

function takeSubchapter(diff: ChapterDiff, side: CompareSide, id: string | null): CompareSide {
  const s = diff.subchapters.find((entry) => entry.id === id);
  if (!s) return side;
  const taken = takeBlocks(
    diff,
    side,
    (e) => (e.olderId !== null && e.olderSubchapter === id) || (e.newerId !== null && e.newerSubchapter === id),
  );
  return {
    ...taken,
    ...(s.model ? { subchapterModels: takeModel(side.subchapterModels ?? {}, s) } : {}),
    ...(s.mainArea ? { mainAreas: takeArea(side.mainAreas ?? [], s) } : {}),
  };
}

export function takeOlder(diff: ChapterDiff, draft: CompareSide, target: TakeTarget): CompareSide {
  switch (target.kind) {
    case 'name':
      return diff.name ? { ...draft, name: diff.name.older } : draft;
    case 'block':
      return takeBlocks(diff, draft, (entry) => entry.id === target.id);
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
  for (const s of diff.subchapters) {
    if (s.model) out = { ...out, subchapterModels: takeModel(out.subchapterModels ?? {}, s) };
    if (s.mainArea) out = { ...out, mainAreas: takeArea(out.mainAreas ?? [], s) };
  }
  return out;
}
