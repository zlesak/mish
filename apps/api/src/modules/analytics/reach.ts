import type { Db, Document, Filter } from 'mongodb';
import { STATEMENTS_COLLECTION } from './statements';

/**
 * R77/AN-026/R91: the chapter count needs this many learners, a subchapter count this many on both sides of it (did /
 * did not).
 */
export const REACH_MIN_LEARNERS = 5;

export interface SubchapterReach {
  subchapterId: string;
  title: string;
  opened: number | null;
  completed: number | null;
  medianDwellMs: number | null;
}

export interface ChapterReach {
  chapterId: string;
  /** `null` below REACH_MIN_LEARNERS, 0 included (R91): never an exact 0-4. */
  learnerCount: number | null;
  sufficient: boolean;
  subchapters: SubchapterReach[];
  /** AN-047: false = the operator does not measure reading time; no median comes out. */
  readingTimeMeasured: boolean;
}

/**
 * The statements that belong to one chapter, as the two branches of the `$match` (each served by its own index: the
 * chapter-opened record by `{o.id, v, ts}`, the subchapter records by `{o.p, o.t}`, migration 20261203000400). `excluded`
 * are the pseudonyms of learners with an objection (AN-052).
 */
export function reachMatch(chapterId: string, excluded: readonly string[]): Filter<Document>[] {
  const not = excluded.length > 0 ? { k: { $nin: [...excluded] } } : {};
  return [
    { 'o.t': 'chapter', 'o.id': chapterId, v: 'experienced', ...not },
    { 'o.t': 'subchapter', 'o.p': chapterId, ...not },
  ] as unknown as Filter<Document>[];
}

interface SubRow {
  _id: string;
  opened: number;
  completed: number;
  dwell: (number | null)[];
}

/** Median of whole milliseconds; the mean of the middle two (rounded) for an even count. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/**
 * Chapter reach (R75 point 3, AN-026): per subchapter of the chapter's current outline how many distinct learners opened
 * and finished it and the median reading time. The threshold is the server's (S3): below REACH_MIN_LEARNERS learners
 * nothing comes out, not even the count (`learnerCount: null`, R91); above it a figure is `null` when it or its
 * complement is below the threshold, because "everybody" or "nobody" of a small known group tells each member's answer.
 * Never a pseudonym, a time or a single learner's value.
 *
 * `learnerCount` = distinct learners with any record of the chapter (the opening, or a subchapter: reading a subchapter
 * implies having opened the chapter, and it keeps `opened <= learnerCount` even when the opening record is gone).
 */
export async function chapterReach(
  db: Db,
  chapterId: string,
  outline: readonly { id: string; title: string }[],
  excluded: readonly string[],
  readingTimeMeasured = true,
): Promise<ChapterReach> {
  const statements = db.collection(STATEMENTS_COLLECTION);
  const branches = reachMatch(chapterId, excluded);
  const [counted] = await statements
    .aggregate<{ n: number }>([{ $match: { $or: branches } }, { $group: { _id: '$k' } }, { $count: 'n' }])
    .toArray();
  const learnerCount = counted?.n ?? 0;
  // R91: no exact count below the threshold, not even 0 - in a small chapter "nobody yet" against "1-4" would tell, with
  // other channels, that someone has started reading.
  if (learnerCount < REACH_MIN_LEARNERS)
    return { chapterId, learnerCount: null, sufficient: false, subchapters: [], readingTimeMeasured };

  const rows = await statements
    .aggregate<SubRow>([
      { $match: branches[1]! },
      // One row per learner and subchapter first: a learner who came back counts once, their visits add up.
      {
        $group: {
          _id: { k: '$k', s: '$o.id' },
          done: { $max: { $cond: [{ $eq: ['$v', 'completed'] }, 1, 0] } },
          timed: { $max: { $cond: [{ $isNumber: '$r.durationMs' }, 1, 0] } },
          dwell: { $sum: { $cond: [{ $isNumber: '$r.durationMs' }, '$r.durationMs', 0] } },
        },
      },
      {
        $group: {
          _id: '$_id.s',
          opened: { $sum: 1 },
          completed: { $sum: '$done' },
          dwell: { $push: { $cond: [{ $eq: ['$timed', 1] }, '$dwell', null] } },
        },
      },
    ])
    .toArray();
  const bySub = new Map(rows.map((r) => [r._id, r]));
  // A count and its complement both at the threshold or above, else nothing.
  const shown = (n: number): number | null =>
    n >= REACH_MIN_LEARNERS && learnerCount - n >= REACH_MIN_LEARNERS ? n : null;
  return {
    chapterId,
    learnerCount,
    sufficient: true,
    readingTimeMeasured,
    subchapters: outline.map((s) => {
      const row = bySub.get(s.id);
      const times = (row?.dwell ?? []).filter((d): d is number => d !== null);
      return {
        subchapterId: s.id,
        title: s.title,
        // Without the time only a completion tells that a subchapter was opened: nobody would be told apart from
        // "not known", so nothing is said (AN-047).
        opened: readingTimeMeasured ? shown(row?.opened ?? 0) : null,
        completed: shown(row?.completed ?? 0),
        medianDwellMs: readingTimeMeasured && times.length >= REACH_MIN_LEARNERS ? median(times) : null,
      };
    }),
  };
}
