import { randomUUID } from 'node:crypto';
import type { AnyBulkWriteOperation, Db } from 'mongodb';
import { objectors } from './exclusions';
import { preferencesOf } from './preferences';
import { ANALYTICS_RAW_RETENTION_DAYS, ROLLUPS_COLLECTION, STATEMENTS_COLLECTION } from './statements';

/** Queue kind of the monthly rollup (worker pool, AS-02). */
export const ROLLUP_JOB = 'analytics-rollup';
/**
 * Dedupe key of every rollup job: the same key QueueWorker.every gives the daily run (`recurring:<kind>`), so the run an
 * objection asks for (AN-052) and the daily run share one queued or running job and two instances never compute the
 * same month at once (DEVCR-AN-8 R2-1).
 */
export const ROLLUP_DEDUPE = `recurring:${ROLLUP_JOB}`;
/** R73/R77: a group smaller than this is never written to a rollup (k-anonymity, AN-006). */
export const ROLLUP_MIN_LEARNERS = 5;
/** Writes per bulk and documents per cursor batch: bounded memory however big a month gets. */
export const ROLLUP_BATCH = 500;
/** One run never computes more months than the raw retention can hold (first start, or after a long outage). */
export const ROLLUP_MAX_MONTHS_PER_RUN = Math.ceil(ANALYTICS_RAW_RETENTION_DAYS / 28) + 1;

/**
 * A monthly summary (ADR 0008 R70/R73, AN-006): counts per verb and object for one closed calendar month (UTC), only
 * for objects that at least ROLLUP_MIN_LEARNERS distinct learners touched, and never a pseudonym. Rollups are not
 * personal data, so they outlive the raw retention and the erasure leaves them as they are. `_id` =
 * `<yyyy-mm>:<kind>:<id>`; kind `month`, id `all` marks a month as done.
 */
export interface RollupDocument {
  _id: string;
  month: string;
  kind: string;
  id: string;
  v?: string;
  t?: string;
  objectId?: string;
  p?: string;
  /** Distinct learners; null on the month marker when fewer than ROLLUP_MIN_LEARNERS. */
  learners: number | null;
  statements: number | null;
  avgScore?: number;
  avgDurationMs?: number;
  run: string;
  computedAt: Date;
  /**
   * Month marker only: `updated` of the newest standing objection the run saw before it read the objectors (null =
   * none). The month is current while no standing objection is newer (runRollup); wall-clock `computedAt` cannot decide
   * that, because an objection's `updated` is taken before it is written (DEVCR-AN-8 R2-2).
   */
  objectionsUpTo?: Date | null;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const monthKey = (d: Date): string => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
const monthStart = (year: number, month0: number) => new Date(Date.UTC(year, month0, 1));

/**
 * A month is summed up only this long after it closed: a learning event waits in the outbox through retries with
 * backoff (minutes) or a relay outage (hours), and a statement dated in the month that arrives after its rollup would
 * never be counted. A week covers both with a wide margin; a later arrival is the accepted loss (DEVCR-AN-2 N2).
 */
export const ROLLUP_LATENESS_DAYS = 7;
const DAY_MS = 24 * 3600 * 1000;

/**
 * The months due for a rollup at `now`, oldest first: closed for at least ROLLUP_LATENESS_DAYS and with raw records
 * possibly still within the retention. The current month is never due.
 */
export function closedMonths(now: Date): string[] {
  const oldest = new Date(now.getTime() - ANALYTICS_RAW_RETENTION_DAYS * DAY_MS);
  const out: string[] = [];
  let y = oldest.getUTCFullYear();
  let m = oldest.getUTCMonth();
  while (monthStart(y, m + 1).getTime() + ROLLUP_LATENESS_DAYS * DAY_MS <= now.getTime()) {
    out.push(`${y}-${pad(m + 1)}`);
    m++;
    if (m === 12) {
      m = 0;
      y++;
    }
  }
  return out;
}

const rangeOf = (month: string): { $gte: Date; $lt: Date } => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return { $gte: monthStart(y, m - 1), $lt: monthStart(y, m) };
};

const markerId = (month: string) => `${month}:month:all`;

/** `updated` of the newest standing objection, or null. A handful of documents (objections are rare); no index needed. */
async function newestObjection(db: Db): Promise<Date | null> {
  const doc = await preferencesOf(db)
    .find({ objection: true }, { projection: { updated: 1 } })
    .sort({ updated: -1 })
    .limit(1)
    .next();
  return doc?.updated ?? null;
}

interface Row {
  _id: { v: string; t: string; id: string; p?: string };
  learners: number;
  statements: number;
  scoreSum: number;
  scored: number;
  durationSum: number;
  timed: number;
}

/**
 * Computes one month and overwrites what an earlier run of it wrote (idempotent: rows of this run replace by `_id`, rows
 * of older runs are removed, the marker comes last). Aggregation spills to disk; results are read and written in
 * batches of ROLLUP_BATCH. Learners with an objection are left out entirely (AN-052), read once per month. The marker
 * records the newest objection read BEFORE the objectors: anything written in between is excluded as well (harmless),
 * and any objection the run did not see is newer than that, so runRollup computes the month again.
 */
export async function rollupMonth(db: Db, month: string, signal?: AbortSignal): Promise<number> {
  const run = randomUUID();
  const computedAt = new Date();
  const ts = rangeOf(month);
  const objectionsUpTo = await newestObjection(db);
  const excluded = await objectors(db);
  const match = excluded.length > 0 ? { ts, k: { $nin: excluded } } : { ts };
  const statements = db.collection(STATEMENTS_COLLECTION);
  const rollups = db.collection<RollupDocument>(ROLLUPS_COLLECTION);
  const cursor = statements.aggregate<Row>(
    [
      { $match: match },
      // Per learner first, so the second stage counts distinct learners without holding their keys in one array.
      {
        $group: {
          _id: { v: '$v', t: '$o.t', id: '$o.id', p: '$o.p', k: '$k' },
          n: { $sum: 1 },
          scoreSum: { $sum: { $cond: [{ $isNumber: '$r.score' }, '$r.score', 0] } },
          scored: { $sum: { $cond: [{ $isNumber: '$r.score' }, 1, 0] } },
          durationSum: { $sum: { $cond: [{ $isNumber: '$r.durationMs' }, '$r.durationMs', 0] } },
          timed: { $sum: { $cond: [{ $isNumber: '$r.durationMs' }, 1, 0] } },
        },
      },
      {
        $group: {
          _id: { v: '$_id.v', t: '$_id.t', id: '$_id.id', p: '$_id.p' },
          learners: { $sum: 1 },
          statements: { $sum: '$n' },
          scoreSum: { $sum: '$scoreSum' },
          scored: { $sum: '$scored' },
          durationSum: { $sum: '$durationSum' },
          timed: { $sum: '$timed' },
        },
      },
      { $match: { learners: { $gte: ROLLUP_MIN_LEARNERS } } },
    ],
    { allowDiskUse: true, batchSize: ROLLUP_BATCH },
  );
  let written = 0;
  let batch: AnyBulkWriteOperation<RollupDocument>[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    await rollups.bulkWrite(batch, { ordered: false });
    written += batch.length;
    batch = [];
  };
  for await (const row of cursor) {
    if (signal?.aborted) throw new Error('analytics rollup aborted');
    const kind = `${row._id.v}-${row._id.t}`;
    const id = row._id.p === undefined || row._id.p === null ? row._id.id : `${row._id.p}/${row._id.id}`;
    const doc: RollupDocument = {
      _id: `${month}:${kind}:${id}`,
      month,
      kind,
      id,
      v: row._id.v,
      t: row._id.t,
      objectId: row._id.id,
      ...(row._id.p === undefined || row._id.p === null ? {} : { p: row._id.p }),
      learners: row.learners,
      statements: row.statements,
      ...(row.scored > 0 ? { avgScore: row.scoreSum / row.scored } : {}),
      ...(row.timed > 0 ? { avgDurationMs: Math.round(row.durationSum / row.timed) } : {}),
      run,
      computedAt,
    };
    batch.push({ replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true } });
    if (batch.length >= ROLLUP_BATCH) await flush();
  }
  await flush();
  await rollups.deleteMany({ month, kind: { $ne: 'month' }, run: { $ne: run } });

  const [total] = await statements
    .aggregate<{ n: number }>([{ $match: match }, { $group: { _id: '$k' } }, { $count: 'n' }], { allowDiskUse: true })
    .toArray();
  const learners = total?.n ?? 0;
  const enough = learners >= ROLLUP_MIN_LEARNERS;
  await rollups.replaceOne(
    { _id: markerId(month) },
    {
      month,
      kind: 'month',
      id: 'all',
      learners: enough ? learners : null,
      statements: enough ? await statements.countDocuments(match) : null,
      run,
      computedAt,
      objectionsUpTo,
    },
    { upsert: true },
  );
  return written;
}

/**
 * The job: every due month (closedMonths) that has no current marker, oldest first. It runs at start and then daily, so
 * a month is summed up on the first run after its lateness window and the other runs find nothing to do.
 *
 * AN-052: a marker that did not see the newest standing objection (`objectionsUpTo`) is not current – the month may still count that learner
 * (the student is promised to be left out "ani se staršími záznamy"), so it is computed again from the raw records that
 * are still there (within the raw retention; the oldest, partly expired month then counts only what remains). An
 * objection enqueues a run at once (MyLearningPreferences); the daily run catches any it missed. A withdrawn objection
 * recomputes nothing: closed months keep leaving the learner out, later ones count them again.
 */
export async function runRollup(db: Db, now: Date, signal?: AbortSignal): Promise<string[]> {
  const months = closedMonths(now).slice(-ROLLUP_MAX_MONTHS_PER_RUN);
  const newest = await newestObjection(db);
  const done = new Set(
    (
      await db
        .collection<RollupDocument>(ROLLUPS_COLLECTION)
        .find({ _id: { $in: months.map(markerId) } }, { projection: { month: 1, objectionsUpTo: 1 } })
        .toArray()
    )
      .filter((d) => newest === null || (d.objectionsUpTo != null && d.objectionsUpTo >= newest))
      .map((d) => d.month),
  );
  const computed: string[] = [];
  for (const month of months) {
    if (done.has(month)) continue;
    if (signal?.aborted) throw new Error('analytics rollup aborted');
    await rollupMonth(db, month, signal);
    computed.push(month);
  }
  return computed;
}
