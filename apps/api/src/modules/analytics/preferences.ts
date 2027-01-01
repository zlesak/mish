import type { Db } from 'mongodb';
import type { LearningStatement } from '@mish/service-kit';
import { ANALYTICS_RAW_RETENTION_DAYS, PREFERENCES_COLLECTION, STATEMENTS_COLLECTION } from './statements';

/**
 * A learner's choices about analytics (ADR 0008 R74): the objection (GDPR art. 21) keyed by the pseudonym, not kept in
 * `users`, so it travels with the analytics data and is erased with it. The document exists only while the objection
 * stands: taking it back deletes it (docs/analytics.md, Retence: kept "until the student takes it back or erasure").
 * Enforced by the ingest on every batch (AN-050) and by every aggregation through `objectors()` (AN-052), the monthly
 * rollup included (a raised objection re-rolls the closed months still within the raw retention, rollup.ts).
 */
export interface PreferencesDocument {
  /** learnerKey */
  _id: string;
  objection: boolean;
  updated: Date;
}

export const preferencesOf = (db: Db) => db.collection<PreferencesDocument>(PREFERENCES_COLLECTION);

/** The record categories a student is shown (contract `LearningDataCategory`, ADR 0008 table of record kinds). */
export type LearningCategory =
  | 'chapter-opened'
  | 'subchapter-completed'
  | 'quiz-attempted'
  | 'quiz-completed'
  | 'subchapter-dwell'
  | 'model-view'
  | 'area-select';

/**
 * Category ← verb and object type of a record (ADR 0008, record kinds): the pair is unique per category, so no record
 * is counted twice. T1 = written by the server, T2 = sent by the browser. Listed always, in this order, even with 0:
 * the student sees what may be collected, not only what has been.
 */
export const LEARNING_CATEGORIES: readonly {
  category: LearningCategory;
  tier: 'T1' | 'T2';
  v: LearningStatement['v'];
  t: LearningStatement['o']['t'];
}[] = [
  { category: 'chapter-opened', tier: 'T1', v: 'experienced', t: 'chapter' },
  { category: 'subchapter-completed', tier: 'T1', v: 'completed', t: 'subchapter' },
  { category: 'quiz-attempted', tier: 'T1', v: 'attempted', t: 'quiz' },
  { category: 'quiz-completed', tier: 'T1', v: 'completed', t: 'quiz' },
  { category: 'subchapter-dwell', tier: 'T2', v: 'experienced', t: 'subchapter' },
  { category: 'model-view', tier: 'T2', v: 'interacted', t: 'model' },
  { category: 'area-select', tier: 'T2', v: 'interacted', t: 'model-area' },
];

export interface LearningPreferences {
  objection: boolean;
  /** Since when the objection stands; null without one. */
  since: Date | null;
}

export interface LearningData {
  collection: { collect: boolean; client: boolean; readingTime: boolean };
  objection: LearningPreferences;
  retentionDays: number;
  oldestRecord: Date | null;
  categories: { category: LearningCategory; tier: 'T1' | 'T2'; count: number }[];
}

export async function preferencesFor(db: Db, k: string): Promise<LearningPreferences> {
  const doc = await preferencesOf(db).findOne({ _id: k });
  return doc?.objection === true ? { objection: true, since: doc.updated } : { objection: false, since: null };
}

/**
 * getMyLearningData (AN-051): the caller's own records by category, the oldest one, the retention and the state of the
 * objection and of the collection. `k` is the pseudonym of the caller's own token; nothing else selects the records.
 * One aggregation over the index `k_ts`; counts only, never a record's content.
 */
export async function myLearningData(db: Db, k: string, collection: LearningData['collection']): Promise<LearningData> {
  const rows = await db
    .collection<LearningStatement>(STATEMENTS_COLLECTION)
    .aggregate<{ _id: { v: string; t: string }; count: number; oldest: Date }>([
      { $match: { k } },
      { $group: { _id: { v: '$v', t: '$o.t' }, count: { $sum: 1 }, oldest: { $min: '$ts' } } },
    ])
    .toArray();
  const counts = new Map(rows.map((r) => [`${r._id.v}/${r._id.t}`, r.count]));
  // The oldest of all own records, also of a kind no category names (none today): the student is told the truth.
  const oldest = rows.reduce<Date | null>((min, r) => (min === null || r.oldest < min ? r.oldest : min), null);
  return {
    collection,
    objection: await preferencesFor(db, k),
    retentionDays: ANALYTICS_RAW_RETENTION_DAYS,
    oldestRecord: oldest,
    categories: LEARNING_CATEGORIES.map(({ category, tier, v, t }) => ({
      category,
      tier,
      count: counts.get(`${v}/${t}`) ?? 0,
    })),
  };
}

/**
 * updateMyLearningPreferences (AN-050, AN-052): raises or takes back the objection of `k`. Idempotent: raising a standing
 * objection keeps its date, taking back a missing one does nothing. Returns the state now and whether it changed (only
 * a change is audited, AUD-004/AUD-010). Taking it back deletes the document (data minimisation, see above).
 */
export async function setObjection(
  db: Db,
  k: string,
  objection: boolean,
  now: Date,
): Promise<{ state: LearningPreferences; changed: boolean }> {
  const prefs = preferencesOf(db);
  if (!objection) {
    const before = await prefs.findOneAndDelete({ _id: k });
    return { state: { objection: false, since: null }, changed: before?.objection === true };
  }
  // One atomic upsert: a standing objection keeps its date (two tabs raising it at once give one date and one change).
  const before = await prefs.findOneAndUpdate(
    { _id: k },
    [
      {
        $set: {
          objection: true,
          updated: { $cond: [{ $eq: ['$objection', true] }, '$updated', now] },
        },
      },
    ],
    { upsert: true, returnDocument: 'before' },
  );
  const changed = before?.objection !== true;
  return { state: { objection: true, since: changed ? now : before.updated }, changed };
}
