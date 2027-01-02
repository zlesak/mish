// The alignments behind the comparison. Both give the mirrored result when the two sides are swapped.

/** Cap of the common-subsequence table, as in the line diff of the editor's conflict dialog. */
export const MAX_CELLS = 1_000_000;

export type Pair = readonly [older: number, newer: number];

function table(a: readonly string[], b: readonly string[]): Pair[] {
  const width = b.length + 1;
  const lengths = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lengths[i * width + j] =
        a[i] === b[j]
          ? lengths[(i + 1) * width + j + 1]! + 1
          : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!);
    }
  }
  const pairs: Pair[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!) i += 1;
    else j += 1;
  }
  return pairs;
}

/** Whether `a` sorts after `b`: the fixed orientation in which a tie is decided. */
function after(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return a.length > b.length;
  const at = a.findIndex((value, i) => value !== b[i]);
  return at >= 0 && a[at]! > b[at]!;
}

/**
 * Positions of the longest common subsequence. Common starts and ends are cut off first; a middle part larger than
 * MAX_CELLS has no common part (all removed, then all added).
 */
export function commonPairs(a: readonly string[], b: readonly string[]): Pair[] {
  if (after(a, b)) return commonPairs(b, a).map(([i, j]) => [j, i] as const);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const left = a.slice(start, a.length - end);
  const right = b.slice(start, b.length - end);
  const middle = left.length * right.length > MAX_CELLS ? [] : table(left, right);
  return [
    ...Array.from({ length: start }, (_, i) => [i, i] as const),
    ...middle.map(([i, j]) => [i + start, j + start] as const),
    ...Array.from({ length: end }, (_, i) => [a.length - end + i, b.length - end + i] as const),
  ];
}

export interface Weighted {
  readonly older: number;
  readonly weight: number;
}

/** A small number of a string, to decide ties the same way from both sides. */
export function tieBreak(first: string, second: string): number {
  const text = first < second ? `${first}\n${second}` : `${second}\n${first}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 22) + 1;
}

/** One step of `base`: larger than any sum of tie-breaks. */
export const WEIGHT = 2 ** 22;

interface Chain {
  readonly sum: number;
  readonly at: number;
  readonly previous: Chain | null;
}

/**
 * The heaviest increasing run of `older` positions in items given in the newer order (O(n log n), a Fenwick tree of
 * prefix maxima): which of them keep their place. Returns their positions in `items`.
 */
export function heaviestRun(items: readonly Weighted[], size: number): Set<number> {
  const tree = new Array<Chain | null>(size + 1).fill(null);
  let best: Chain | null = null;
  for (const [at, { older, weight }] of items.entries()) {
    let previous: Chain | null = null;
    for (let i = older; i > 0; i -= i & -i) {
      const node = tree[i]!;
      if (node && node.sum > (previous?.sum ?? 0)) previous = node;
    }
    const chain: Chain = { sum: (previous?.sum ?? 0) + weight, at, previous };
    for (let i = older + 1; i <= size; i += i & -i) {
      if (chain.sum > (tree[i]?.sum ?? 0)) tree[i] = chain;
    }
    if (chain.sum > (best?.sum ?? 0)) best = chain;
  }
  const kept = new Set<number>();
  for (let node: Chain | null = best; node; node = node.previous) kept.add(node.at);
  return kept;
}
