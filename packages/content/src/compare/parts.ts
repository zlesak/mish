// Pairing of list items and table rows: equal ones first, between them by similarity in a small gap, else by order.
import { commonPairs, type Pair } from './align.js';
import type { Token } from './words.js';

/** Above this many parts on either side of a gap they are paired by order. */
export const MAX_SIMILAR = 50;
const MIN_SIMILARITY = 0.4;

export interface Part {
  /** Equal parts have equal keys. */
  readonly key: string;
  readonly words: () => readonly Token[];
}

export type Aligned = readonly [older: number | null, newer: number | null];

/** Shared words of two parts (Dice), without their order. */
function similarity(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>, size: number): number {
  let shared = 0;
  for (const [word, count] of a) shared += Math.min(count, b.get(word) ?? 0);
  return size ? (2 * shared) / size : 0;
}

function bag(part: Part) {
  const counts = new Map<string, number>();
  const words = part.words();
  for (const { text } of words) counts.set(text, (counts.get(text) ?? 0) + 1);
  return { counts, size: words.length };
}

/** The pairs of the greatest total similarity that keep the order. */
function similarPairs(a: readonly Part[], b: readonly Part[]): Pair[] {
  const left = a.map(bag);
  const right = b.map(bag);
  const score = left.map((p) =>
    right.map((q) => {
      const s = similarity(p.counts, q.counts, p.size + q.size);
      return s >= MIN_SIMILARITY ? s : 0;
    }),
  );
  const total = Array.from({ length: a.length + 1 }, () => new Float64Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const paired = score[i]![j] ? score[i]![j]! + total[i + 1]![j + 1]! : 0;
      total[i]![j] = Math.max(total[i + 1]![j]!, total[i]![j + 1]!, paired);
    }
  }
  const pairs: Pair[] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (score[i]![j] && total[i]![j] === score[i]![j]! + total[i + 1]![j + 1]!) pairs.push([i++, j++]);
    else if (total[i + 1]![j]! >= total[i]![j + 1]!) i += 1;
    else j += 1;
  }
  return pairs;
}

function gapPairs(a: readonly Part[], b: readonly Part[]): Pair[] {
  if (a.length === 0 || b.length === 0) return [];
  if (a.length > MAX_SIMILAR || b.length > MAX_SIMILAR) {
    return Array.from({ length: Math.min(a.length, b.length) }, (_, i) => [i, i] as const);
  }
  // Ties are decided in one orientation, so that swapping the sides mirrors the result.
  if (a.map((p) => p.key).join('\n') > b.map((p) => p.key).join('\n')) {
    return similarPairs(b, a).map(([i, j]) => [j, i] as const);
  }
  return similarPairs(a, b);
}

export function alignParts(a: readonly Part[], b: readonly Part[]): Aligned[] {
  const anchors = commonPairs(
    a.map((p) => p.key),
    b.map((p) => p.key),
  );
  const out: Aligned[] = [];
  let i = 0;
  let j = 0;
  const gap = (x: number, y: number) => {
    const startA = i;
    const startB = j;
    for (const [p, q] of gapPairs(a.slice(startA, x), b.slice(startB, y))) {
      while (i < startA + p) out.push([i++, null]);
      while (j < startB + q) out.push([null, j++]);
      out.push([i++, j++]);
    }
    while (i < x) out.push([i++, null]);
    while (j < y) out.push([null, j++]);
  };
  for (const [x, y] of anchors) {
    gap(x, y);
    out.push([i++, j++]);
  }
  gap(a.length, b.length);
  return out;
}
