// The attempt plan (R41, R50): shuffled ordering items and matching right column, random letters for texture
// areas. Options of choice questions are NOT shuffled (R41: authors write "a) … d) all of the above").
// Reading a plan back never trusts it blindly: an order that is not a permutation of the question's items, or
// letters that do not cover its areas, fall back to a deterministic order that does not depend on the key
// (sorted ids or colours; ids are server-minted random, R41), so nothing here throws or reveals author order.
// A letter of the plan also carries its area's stable id (ASM-068): server only, the student's shape drops it (R50).
import type { Item } from '../types/index.js';
import { shuffle, type Rng } from './rng.js';
import type { AttemptPlan, AttemptSnapshot, PlanLetter, QuestionPlan, SnapshotQuestion } from './types.js';

/** 0 → A, 25 → Z, 26 → AA, … (R50, main 30. 11.: no cap beyond the CSV bound). */
export function letterName(index: number): string {
  let n = index;
  let s = '';
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/** Items whose order the plan shuffles: ordering items, the matching right column. */
export function shuffledItems(q: SnapshotQuestion): readonly Item[] | null {
  if (q.type === 'ORDERING') return q.items;
  if (q.type === 'MATCHING') return q.rightItems;
  // A new type has to be placed here or above.
  q.type satisfies 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE' | 'OPEN_TEXT' | 'TEXTURE_CLICK';
  return null;
}

/**
 * The shuffled order and letters of one attempt (R41, R50). `rng` MUST be backed by a CSPRNG whose state the student
 * cannot know, e.g. `() => crypto.randomInt(2 ** 32) / 2 ** 32` (DEVCR MAJOR-4, main 30. 11.): a generator seeded
 * from attemptId (or anything else in a response) lets the student recompute the plan and get the key back. Store
 * the returned plan server-side in the attempt; never send it, nor any seed.
 */
export function createAttemptPlan(snapshot: AttemptSnapshot, rng: Rng): AttemptPlan {
  return {
    questions: snapshot.questions.map((q): QuestionPlan => {
      const items = shuffledItems(q);
      if (items) return { questionId: q.questionId, order: shuffle(items, rng).map((i) => i.itemId) };
      if (q.type === 'TEXTURE_CLICK') {
        const areas = shuffle(q.areas, rng);
        return {
          questionId: q.questionId,
          letters: areas.map((a, i) => ({ letter: letterName(i), color: a.color, areaId: a.areaId })),
        };
      }
      return { questionId: q.questionId };
    }),
  };
}

const planOf = (plan: AttemptPlan, questionId: string): QuestionPlan | undefined =>
  Array.isArray(plan?.questions) ? plan.questions.find((p) => p?.questionId === questionId) : undefined;

/** The items in the attempt's order (see the header for the fallback). */
export function orderedItems(q: SnapshotQuestion, plan: AttemptPlan): readonly Item[] {
  const items = shuffledItems(q) ?? [];
  const order = planOf(plan, q.questionId)?.order;
  const byId = new Map(items.map((i) => [i.itemId, i]));
  if (Array.isArray(order) && order.length === items.length && new Set(order).size === order.length) {
    const out = order.map((id) => byId.get(id));
    if (out.every((i) => i !== undefined)) return out as Item[];
  }
  return [...items].sort((a, b) => (a.itemId < b.itemId ? -1 : 1));
}

/**
 * Letters of a texture question sorted A, B, …; each area of the snapshot exactly once, with its colour and stable id
 * as the snapshot has them (see the header for the fallback). Server only: the student gets `letter` and `color`.
 */
export function lettersOf(q: SnapshotQuestion, plan: AttemptPlan): readonly PlanLetter[] {
  if (q.type !== 'TEXTURE_CLICK') return [];
  const letters = planOf(plan, q.questionId)?.letters;
  const byId = new Map(q.areas.map((a) => [a.areaId, a]));
  if (
    Array.isArray(letters) &&
    letters.length === byId.size &&
    new Set(letters.map((l) => l?.areaId)).size === letters.length &&
    new Set(letters.map((l) => l?.letter)).size === letters.length &&
    letters.every((l, i) => l?.letter === letterName(i) && byId.get(l.areaId)?.color === l.color)
  )
    return letters.map((l) => ({ letter: l.letter, color: l.color, areaId: l.areaId }));
  return [...q.areas]
    .sort((a, b) => (a.color < b.color ? -1 : a.color > b.color ? 1 : a.areaId < b.areaId ? -1 : 1))
    .map((a, i) => ({ letter: letterName(i), color: a.color, areaId: a.areaId }));
}
