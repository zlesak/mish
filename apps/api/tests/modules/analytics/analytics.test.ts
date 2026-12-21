import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { ClientSession, MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { defaultFlagValues, type FlagName } from '@mish/flags';
import type { ServerFlags } from '@mish/flags/server';
import {
  CONSUMED_COLLECTION,
  DEAD_TTL_INDEX,
  JOBS_COLLECTION,
  JobQueue,
  KIT_MONGO,
  LearningEventPublisher,
  learnerKey,
  OUTBOX_COLLECTION,
  OUTBOX_DEAD_RETENTION_DAYS_MAX,
  OutboxRelay,
  QueueWorker,
  ServiceKitModule,
  type AppConfig,
  type EventEnvelope,
  type LearningEventData,
  type LearningRecordInput,
  type LearningStatement,
  type OutboxDocument,
} from '@mish/service-kit';
import { captureLogger, testConfig } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { FEATURE_FLAGS, FlagsModule } from '../../../src/modules/flags';
import { AnalyticsModule, AnalyticsPublicApi } from '../../../src/modules/analytics/index';
import { preferencesOf } from '../../../src/modules/analytics/preferences';
import { LearningRecordedConsumer } from '../../../src/modules/analytics/recorded.consumer';
import {
  closedMonths,
  monthKey,
  ROLLUP_JOB,
  ROLLUP_LATENESS_DAYS,
  rollupMonth,
  runRollup,
  type RollupDocument,
} from '../../../src/modules/analytics/rollup';
import { ANALYTICS_CLOCK, ROLLUP_EVERY_MS, RollupScheduler } from '../../../src/modules/analytics/rollup.scheduler';
import {
  ANALYTICS_RAW_RETENTION_DAYS,
  ANALYTICS_RAW_RETENTION_S,
  PREFERENCES_COLLECTION,
  ROLLUPS_COLLECTION,
  STATEMENTS_COLLECTION,
} from '../../../src/modules/analytics/statements';

// The `analytics` module (AN-2, ADR 0008 R70–R74) in the app's composition on a Testcontainers Mongo replica set with
// the real migrations (the TTL and the outbox index are part of what is tested): the publisher bound to the flag, the
// consumer (idempotence, dead-letter without content), the erasure including the outbox, the monthly rollup (k ≥ 5).
//
// Time (FIX-crs018 lesson): MongoDB's TTL monitor sweeps `analytics_statements` by the server's real clock. Every `ts`
// written here is at or after the real time (the rollup's fake "now" lies two months ahead), so a TTL pass during the
// run can never remove a record a test still counts.

const KEY = 'mish-test-learner-key-0000000000000000';
const BART = 'bart-sub';
const ERIK = 'erik-sub';
const K_BART = learnerKey(BART, KEY);
const K_ERIK = learnerKey(ERIK, KEY);
const realNow = new Date();
/** The rollup's fake now: day 10 of the month after next, past the lateness window of the month before. */
const T0 = new Date(Date.UTC(realNow.getUTCFullYear(), realNow.getUTCMonth() + 2, 10));
/** The month before T0: closed at T0, and in the future for the database clock. */
const CLOSED = new Date(Date.UTC(realNow.getUTCFullYear(), realNow.getUTCMonth() + 1, 10));

let t: TestDatabase;
let app: INestApplication;
const log = captureLogger();
const flag = { on: true, asked: [] as string[] };
const clock = { now: T0 };

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: t.url });
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false', ANALYTICS_LEARNER_KEY: KEY }),
        logger: log.logger,
      }),
      FlagsModule.forRoot(defaultFlagValues()),
      AnalyticsModule,
    ],
  })
    .overrideProvider(FEATURE_FLAGS)
    .useValue({
      isEnabled: async (name: FlagName) => (flag.asked.push(name), flag.on),
      webValues: () => ({}) as never,
      client: undefined as never,
    } satisfies ServerFlags)
    .overrideProvider(ANALYTICS_CLOCK)
    .useValue(() => clock.now)
    .compile();
  app = ref.createNestApplication({ logger: false });
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await t?.close();
});
beforeEach(async () => {
  flag.on = true;
  flag.asked = [];
  clock.now = T0;
  for (const c of [
    STATEMENTS_COLLECTION,
    PREFERENCES_COLLECTION,
    ROLLUPS_COLLECTION,
    OUTBOX_COLLECTION,
    CONSUMED_COLLECTION,
    JOBS_COLLECTION,
  ])
    await t.db.collection(c).deleteMany({});
});

const publisher = () => app.get(LearningEventPublisher);
const relay = () => app.get(OutboxRelay);
const statements = () => t.db.collection<LearningStatement>(STATEMENTS_COLLECTION);
const outbox = () => t.db.collection<OutboxDocument>(OUTBOX_COLLECTION);

const reading: LearningRecordInput = {
  v: 'completed',
  o: { t: 'subchapter', id: 's-1', p: 'ch-1' },
  c: { chapterId: 'ch-1' },
};

async function inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
  // The app's client: the publisher writes through it (a session belongs to one client).
  const session = app.get<MongoClient>(KIT_MONGO).startSession();
  let out: T | undefined;
  try {
    await session.withTransaction(async () => {
      out = await work(session);
    });
  } finally {
    await session.endSession();
  }
  return out as T;
}

const record = (sub: string, input: LearningRecordInput = reading) =>
  inTransaction((session) => publisher().record(sub, input, { session }));

/** Everything stored in analytics_* and the outbox, as JSON (for "no sub anywhere"). */
async function everything(): Promise<string> {
  const docs = [];
  for (const c of [STATEMENTS_COLLECTION, PREFERENCES_COLLECTION, ROLLUPS_COLLECTION, OUTBOX_COLLECTION])
    docs.push(...(await t.db.collection(c).find().toArray()));
  return JSON.stringify(docs);
}

describe('publisher → outbox → consumer (R72)', () => {
  it('AN-001: the statement carries the pseudonym HMAC(sub, ANALYTICS_LEARNER_KEY); no sub in analytics_* or the outbox', async () => {
    const envelope = await record(BART);
    expect(await relay().drain()).toBe(1);
    const stored = await statements().find().toArray();
    expect(stored).toEqual([
      {
        _id: envelope?.eventId,
        k: K_BART,
        v: 'completed',
        o: { t: 'subchapter', id: 's-1', p: 'ch-1' },
        c: { chapterId: 'ch-1', src: 'server', rel: 'dev' },
        ts: expect.any(Date),
        stored: expect.any(Date),
      },
    ]);
    await preferencesOf(t.db).insertOne({ _id: K_BART, objection: false, updated: new Date() });
    expect(await everything()).not.toContain(BART);
    expect(publisher().learnerKeyOf(BART)).toBe(K_BART);
  });

  it('AN-007: with `analytics.collect` off the producers emit nothing; the publisher asks exactly that flag', async () => {
    flag.on = false;
    expect(await record(BART)).toBeNull();
    expect(await outbox().countDocuments()).toBe(0);
    expect(flag.asked).toEqual(['analytics.collect']);
    flag.on = true;
    expect(await record(BART)).not.toBeNull();
  });

  it('AN-005: a redelivered event (relay crash, lost dedup record) or an already stored statement changes nothing', async () => {
    const envelope = await record(BART);
    await relay().drain();
    // The relay crashed after the consumer's commit but before "published", and the dedup record is gone (replay).
    await outbox().updateOne({ _id: envelope!.eventId }, { $set: { status: 'pending' }, $unset: { publishedAt: '' } });
    await t.db.collection(CONSUMED_COLLECTION).deleteMany({});
    expect(await relay().drain()).toBe(1);
    expect(await statements().countDocuments()).toBe(1);
    const entry = await outbox().findOne({ _id: envelope!.eventId });
    expect(entry).toMatchObject({ status: 'published', attempts: 0 });
    expect(entry?.lastError).toBeUndefined();
  });

  it('a record outside the schema is dead-lettered; neither the record nor the pseudonym reaches the log', async () => {
    const envelope = await record(BART);
    // A producer bypassing the publisher: a canary field and a name. One failed delivery before the limit (8).
    await outbox().updateOne(
      { _id: envelope!.eventId },
      { $set: { attempts: 7, 'envelope.data.name': 'KANAREK-1', 'envelope.data.o.id': 'KANAREK 2' } },
    );
    const mark = log.raw().length;
    await relay().drain();
    // deadAt starts the TTL of dead entries (#317, T-AN-R10): the pseudonym does not stay past the retention.
    expect(await outbox().findOne({ _id: envelope!.eventId })).toMatchObject({
      status: 'dead',
      attempts: 8,
      deadAt: expect.any(Date),
    });
    expect(await statements().countDocuments()).toBe(0);
    const written = log.raw().slice(mark);
    expect(written).toContain('dead-letter');
    expect(written).toContain('LearningEventRecorded v1: data outside the schema');
    for (const secret of ['KANAREK', K_BART, BART]) expect(written).not.toContain(secret);
  });

  it('an unknown version is refused the same way (no silent reading of a future shape)', async () => {
    const envelope = await record(BART);
    await outbox().updateOne({ _id: envelope!.eventId }, { $set: { attempts: 7, 'envelope.version': 2 } });
    await relay().drain();
    expect(await outbox().findOne({ _id: envelope!.eventId })).toMatchObject({ status: 'dead' });
    expect(await statements().countDocuments()).toBe(0);
  });
});

describe('erasure (R73)', () => {
  /** Per learner: one delivered statement (outbox entry published), one dead-lettered and one pending entry, preferences. */
  async function seed(...subs: string[]): Promise<void> {
    for (const sub of subs) await record(sub);
    await relay().drain();
    for (const sub of subs) {
      const dead = await record(sub);
      await outbox().updateOne({ _id: dead!.eventId }, { $set: { status: 'dead' } });
      await record(sub); // pending, not delivered yet
      await preferencesOf(t.db).insertOne({ _id: learnerKey(sub, KEY), objection: true, updated: new Date() });
    }
  }

  it('AN-004: erase(sub) removes the statements, the preferences and the outbox entries (pending, published, dead)', async () => {
    await seed(BART, ERIK);
    const mark = log.raw().length;
    await app.get(AnalyticsPublicApi).erase(BART);
    expect(await statements().countDocuments({ k: K_BART })).toBe(0);
    expect(await preferencesOf(t.db).countDocuments({ _id: K_BART })).toBe(0);
    expect(await outbox().countDocuments({ 'envelope.data.k': K_BART })).toBe(0);
    // erik untouched
    expect(await statements().countDocuments({ k: K_ERIK })).toBe(1);
    expect(await preferencesOf(t.db).countDocuments({ _id: K_ERIK })).toBe(1);
    expect(await outbox().countDocuments({ 'envelope.data.k': K_ERIK })).toBe(3);
    // Nothing comes back: the pending entry is gone, so a later relay pass writes nothing for bart.
    await relay().drain();
    expect(await statements().countDocuments({ k: K_BART })).toBe(0);
    // Idempotent, and the log line carries counts only.
    await app.get(AnalyticsPublicApi).erase(BART);
    const lines = log.raw().slice(mark);
    expect(lines).toContain('"mish.analytics.outbox":3');
    expect(lines).toContain('"mish.analytics.statements":1');
    for (const secret of [BART, K_BART]) expect(lines).not.toContain(secret);
  });

  it('AN-004: a delivery that runs after the erasure purged its entry writes nothing (the consumer holds its entry)', async () => {
    const envelope = await record(BART);
    const delivered = (await outbox().findOne({ _id: envelope!.eventId }))!.envelope as EventEnvelope;
    // The relay claimed the entry before the erasure; the erasure commits; then the consumer's transaction runs.
    await app.get(AnalyticsPublicApi).erase(BART);
    await inTransaction((session) => app.get(LearningRecordedConsumer).handle(delivered, session));
    expect(await statements().countDocuments()).toBe(0);
  });
});

describe('erasure racing a delivery (R73)', () => {
  it('AN-004: an erasure during an uncommitted delivery waits for it, then removes what it wrote', async () => {
    const envelope = await record(BART);
    const delivered = (await outbox().findOne({ _id: envelope!.eventId }))!.envelope as EventEnvelope;
    const session = app.get<MongoClient>(KIT_MONGO).startSession();
    try {
      session.startTransaction();
      // The consumer has held its outbox entry and written the statement; the transaction is still open.
      await app.get(LearningRecordedConsumer).handle(delivered, session);
      let finished = false;
      const erasing = app
        .get(AnalyticsPublicApi)
        .erase(BART)
        .then(() => {
          finished = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(finished).toBe(false); // blocked on the held entry
      await session.commitTransaction();
      await erasing;
    } finally {
      await session.endSession();
    }
    expect(await statements().countDocuments({ k: K_BART })).toBe(0);
    expect(await outbox().countDocuments({ 'envelope.data.k': K_BART })).toBe(0);
  });
});

describe('collection stays off in production (R74)', () => {
  const repo = path.resolve(__dirname, '../../../../..');
  it('AN-007: the env template production starts from enables no analytics flag and ships no learner key', () => {
    const template = fs.readFileSync(path.join(repo, 'infra/staging.env.example'), 'utf8');
    const active = template.split('\n').filter((l) => !l.trimStart().startsWith('#'));
    expect(active.filter((l) => /analytics\./.test(l))).toEqual([]);
    expect(active.filter((l) => l.startsWith('ANALYTICS_LEARNER_KEY'))).toEqual(['ANALYTICS_LEARNER_KEY=']);
    // Only e2e stacks switch collection on, and they get a random key.
    const stack = fs.readFileSync(path.join(repo, 'e2e/scripts/stack.sh'), 'utf8');
    expect(stack).toContain(`echo 'FEATURE_FLAGS={"analytics.collect":true,"analytics.client":true}' >>"$ENV_FILE"`);
    expect(stack).toContain('infra/deploy/ensure-keys.sh" "$ENV_FILE"');
  });
});

describe('retention (R73)', () => {
  it('AN-003: analytics_statements has a TTL index on ts of 395 days (from the migration) and the query indexes', async () => {
    const indexes = await statements().indexes();
    const ttl = indexes.find((i) => i.name === 'ts_ttl');
    expect(ttl).toMatchObject({ key: { ts: 1 }, expireAfterSeconds: 395 * 24 * 3600 });
    expect(ANALYTICS_RAW_RETENTION_S).toBe(ttl?.expireAfterSeconds);
    expect(ANALYTICS_RAW_RETENTION_DAYS).toBe(395);
    expect(indexes.map((i) => i.name)).toEqual(
      expect.arrayContaining(['k_ts', 'object_verb_ts', 'quiz_verb', 'model_objectType']),
    );
  });

  it('T-AN-R10: dead outbox entries (with a pseudonym in learning events) expire no later than the raw records (#317)', async () => {
    await expect
      .poll(async () => (await outbox().indexes()).find((i) => i.name === DEAD_TTL_INDEX), { timeout: 10_000 })
      .toMatchObject({ key: { deadAt: 1 }, partialFilterExpression: { status: 'dead' } });
    const ttl = (await outbox().indexes()).find((i) => i.name === DEAD_TTL_INDEX);
    expect(ttl?.expireAfterSeconds).toBeLessThanOrEqual(ANALYTICS_RAW_RETENTION_S);
    expect(OUTBOX_DEAD_RETENTION_DAYS_MAX).toBeLessThanOrEqual(ANALYTICS_RAW_RETENTION_DAYS);
  });

  it('the erasure finds a learner’s outbox entries through a partial index over learning events only', async () => {
    const index = (await outbox().indexes()).find((i) => i.name === 'learning_k');
    expect(index).toMatchObject({
      key: { 'envelope.data.k': 1 },
      partialFilterExpression: { 'envelope.type': 'LearningEventRecorded' },
    });
    await record(BART);
    const plan = (await outbox()
      .find({ 'envelope.type': 'LearningEventRecorded', 'envelope.data.k': K_BART })
      .explain()) as { queryPlanner: { winningPlan: unknown } };
    expect(JSON.stringify(plan.queryPlanner.winningPlan)).toContain('learning_k');
  });
});

// ----------------------------------------------------------------------------------------------------- rollup

let seq = 0;
const quizCompletion = (k: string, quizId: string, score: number, ts = CLOSED): LearningStatement => {
  const data: LearningEventData = {
    k,
    v: 'completed',
    o: { t: 'quiz', id: quizId },
    r: { completion: 'submitted', score, durationMs: 60_000 },
    c: { quizId, src: 'server', rel: 'dev' },
    ts,
  };
  return { ...data, _id: `s-${++seq}`, stored: ts };
};
const learners = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => learnerKey(`${prefix}-${i}`, KEY));

describe('monthly rollup (R70, R73)', () => {
  it('AN-006: counts per verb and object only where ≥ 5 learners, never a pseudonym; 4 learners leave no row', async () => {
    const five = learners(5, 'student');
    const four = learners(4, 'other');
    await statements().insertMany([
      ...five.map((k, i) => quizCompletion(k, 'quiz-5', i % 2 === 0 ? 1 : 0.5)),
      quizCompletion(five[0]!, 'quiz-5', 0), // a second attempt of one learner: 6 statements, still 5 learners
      ...four.map((k) => quizCompletion(k, 'quiz-4', 1)),
    ]);
    const month = monthKey(CLOSED);
    expect(await runRollup(t.db, T0)).toContain(month);
    const rows = await t.db.collection<RollupDocument>(ROLLUPS_COLLECTION).find({ month }).toArray();
    expect(rows.find((r) => r._id === `${month}:completed-quiz:quiz-5`)).toMatchObject({
      learners: 5,
      statements: 6,
      avgScore: (1 + 0.5 + 1 + 0.5 + 1 + 0) / 6,
      avgDurationMs: 60_000,
    });
    expect(rows.find((r) => r.id === 'quiz-4')).toBeUndefined();
    expect(rows.find((r) => r.kind === 'month')).toMatchObject({ learners: 9, statements: 10 });
    const json = JSON.stringify(rows);
    for (const k of [...five, ...four]) expect(json).not.toContain(k);
  });

  it('AN-006: a month with fewer than 5 learners in total gets a marker without counts', async () => {
    await statements().insertMany(learners(4, 'few').map((k) => quizCompletion(k, 'quiz-1', 1)));
    await runRollup(t.db, T0);
    const marker = await t.db
      .collection<RollupDocument>(ROLLUPS_COLLECTION)
      .findOne({ _id: `${monthKey(CLOSED)}:month:all` });
    expect(marker).toMatchObject({ learners: null, statements: null });
    expect(await t.db.collection(ROLLUPS_COLLECTION).countDocuments({ kind: { $ne: 'month' } })).toBe(0);
  });

  it('computes each closed month once; the current month is never summed up; a recompute overwrites idempotently', async () => {
    const five = learners(5, 'student');
    await statements().insertMany([
      ...five.map((k) => quizCompletion(k, 'quiz-a', 1)),
      ...five.map((k) => quizCompletion(k, 'quiz-now', 1, new Date(T0.getTime() + 3600_000))),
    ]);
    const first = await runRollup(t.db, T0);
    expect(first).toEqual(closedMonths(T0));
    expect(first).not.toContain(monthKey(T0));
    expect(await runRollup(t.db, T0)).toEqual([]);
    expect(await t.db.collection(ROLLUPS_COLLECTION).countDocuments({ id: 'quiz-now' })).toBe(0);
    // One learner erased: a forced recompute of the month drops the row that no longer reaches k ≥ 5.
    await statements().deleteMany({ k: five[0] });
    await rollupMonth(t.db, monthKey(CLOSED));
    expect(await t.db.collection(ROLLUPS_COLLECTION).countDocuments({ id: 'quiz-a' })).toBe(0);
  });

  it('closedMonths covers the raw retention: 13–14 closed months, oldest first, never the current one', () => {
    const months = closedMonths(new Date('2027-03-15T12:00:00Z'));
    expect(months.at(-1)).toBe('2027-02');
    expect(months[0]).toBe('2026-02');
    expect(months).toHaveLength(13);
    // February is due only once its lateness window (7 days after it closed) is over.
    expect(ROLLUP_LATENESS_DAYS).toBe(7);
    expect(closedMonths(new Date('2027-03-07T23:59:59Z')).at(-1)).toBe('2027-01');
    expect(closedMonths(new Date('2027-03-08T00:00:00Z')).at(-1)).toBe('2027-02');
  });

  it('a statement delivered late (outbox backoff, relay outage) within the lateness window is still counted', async () => {
    const five = learners(5, 'late');
    const firstOfNext = new Date(Date.UTC(CLOSED.getUTCFullYear(), CLOSED.getUTCMonth() + 1, 1));
    await statements().insertMany(five.slice(0, 4).map((k) => quizCompletion(k, 'quiz-late', 1)));
    // Runs during the window compute nothing for the month (the 1st and day 7 after it closed).
    for (const days of [0, ROLLUP_LATENESS_DAYS - 1]) {
      const at = new Date(firstOfNext.getTime() + days * 24 * 3600_000);
      expect(await runRollup(t.db, at)).not.toContain(monthKey(CLOSED));
    }
    // The fifth learner's record arrives late, still dated in the closed month.
    await statements().insertOne(quizCompletion(five[4]!, 'quiz-late', 1));
    const due = new Date(firstOfNext.getTime() + ROLLUP_LATENESS_DAYS * 24 * 3600_000);
    expect(await runRollup(t.db, due)).toContain(monthKey(CLOSED));
    expect(await t.db.collection<RollupDocument>(ROLLUPS_COLLECTION).findOne({ id: 'quiz-late' })).toMatchObject({
      learners: 5,
    });
  });

  it('AN-052 (P1): 5 learners in a closed month, 1 with an objection → 4 learners: no row, the marker has no counts', async () => {
    const five = learners(5, 'objecting');
    await statements().insertMany(five.map((k) => quizCompletion(k, 'quiz-obj', 1)));
    await t.db
      .collection(PREFERENCES_COLLECTION)
      .insertOne({ _id: five[2] as never, objection: true, updated: new Date() });
    await rollupMonth(t.db, monthKey(CLOSED));
    expect(await t.db.collection(ROLLUPS_COLLECTION).countDocuments({ id: 'quiz-obj' })).toBe(0);
    expect(
      await t.db.collection<RollupDocument>(ROLLUPS_COLLECTION).findOne({ _id: `${monthKey(CLOSED)}:month:all` }),
    ).toMatchObject({ learners: null, statements: null });
    // with 6 learners the objector still does not count: learners 5, statements 5
    await statements().insertOne(quizCompletion(learnerKey('objecting-extra', KEY), 'quiz-obj', 1));
    await rollupMonth(t.db, monthKey(CLOSED));
    expect(await t.db.collection<RollupDocument>(ROLLUPS_COLLECTION).findOne({ id: 'quiz-obj' })).toMatchObject({
      learners: 5,
      statements: 5,
    });
    expect(
      await t.db.collection<RollupDocument>(ROLLUPS_COLLECTION).findOne({ _id: `${monthKey(CLOSED)}:month:all` }),
    ).toMatchObject({ learners: 5, statements: 5 });
  });

  it('AN-052: an objection raised after a month was rolled up makes the next run compute it again without the learner', async () => {
    const five = learners(5, 'later');
    await statements().insertMany(five.map((k) => quizCompletion(k, 'quiz-later', 1)));
    // an older objection of someone else: only the NEWEST objection decides whether a marker is current
    await t.db.collection(PREFERENCES_COLLECTION).insertOne({
      _id: learnerKey('long-ago', KEY) as never,
      objection: true,
      updated: new Date(Date.now() - 86_400_000),
    });
    expect(await runRollup(t.db, T0)).toContain(monthKey(CLOSED));
    expect(await t.db.collection(ROLLUPS_COLLECTION).countDocuments({ id: 'quiz-later' })).toBe(1);
    expect(await runRollup(t.db, T0)).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await t.db
      .collection(PREFERENCES_COLLECTION)
      .insertOne({ _id: five[0] as never, objection: true, updated: new Date() });
    expect(await runRollup(t.db, T0)).toContain(monthKey(CLOSED));
    expect(await t.db.collection(ROLLUPS_COLLECTION).countDocuments({ id: 'quiz-later' })).toBe(0);
    // computed after the objection: current again, nothing more to do
    expect(await runRollup(t.db, T0)).toEqual([]);
  });

  it('AN-052 (window): an objection written after the run read the objectors, dated before it, makes the month stale', async () => {
    const five = learners(5, 'window');
    await statements().insertMany(five.map((k) => quizCompletion(k, 'quiz-window', 1)));
    expect(await runRollup(t.db, T0)).toContain(monthKey(CLOSED));
    const marker = () =>
      t.db.collection<RollupDocument>(ROLLUPS_COLLECTION).findOne({ _id: `${monthKey(CLOSED)}:month:all` });
    expect((await marker())?.objectionsUpTo).toBeNull();
    // The API took `updated` before the run started and wrote the objection after the run had read the objectors: the
    // objection is older than `computedAt`, yet the run did not see it.
    const updated = new Date(((await marker())?.computedAt as Date).getTime() - 60_000);
    await t.db.collection(PREFERENCES_COLLECTION).insertOne({ _id: five[1] as never, objection: true, updated });
    expect(await runRollup(t.db, T0)).toContain(monthKey(CLOSED));
    expect(await t.db.collection(ROLLUPS_COLLECTION).countDocuments({ id: 'quiz-window' })).toBe(0);
    expect((await marker())?.objectionsUpTo).toEqual(updated);
    expect(await runRollup(t.db, T0)).toEqual([]);
  });

  it('runs as the queue job `analytics-rollup` on the worker (clock of the module)', async () => {
    await statements().insertMany(learners(5, 'student').map((k) => quizCompletion(k, 'quiz-job', 1)));
    await app.get(JobQueue).enqueue({ kind: ROLLUP_JOB, payload: {} });
    await app.get(QueueWorker).drain();
    expect(
      await t.db
        .collection<RollupDocument>(ROLLUPS_COLLECTION)
        .findOne({ _id: `${monthKey(CLOSED)}:completed-quiz:quiz-job` }),
    ).toMatchObject({ learners: 5 });
  });

  it('is scheduled at start and daily, only where workers run', () => {
    const calls: [string, number][] = [];
    const worker = {
      every: (_q: unknown, kind: string, ms: number) => calls.push([kind, ms]),
    } as unknown as QueueWorker;
    const make = (on: boolean) =>
      new RollupScheduler({ WORKERS_ENABLED: on } as AppConfig, log.logger, () => T0, {} as JobQueue, worker);
    make(false).onApplicationBootstrap();
    expect(calls).toEqual([]);
    make(true).onApplicationBootstrap();
    expect(calls).toEqual([[ROLLUP_JOB, ROLLUP_EVERY_MS]]);
  });
});

describe('module boundaries (AR-03, R72)', () => {
  it('nobody but the app’s composition (app.module, configure-app) imports `analytics`; producers use the kit’s LearningEventPublisher', () => {
    const src = path.resolve(__dirname, '../../../src');
    // configure-app sets the 8 kB body limit of the browser ingest (AN-7), like the limits of the other modules.
    const composition = [path.join(src, 'app.module.ts'), path.join(src, 'configure-app.ts')];
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (full !== path.join(src, 'modules/analytics')) walk(full);
        } else if (/\.tsx?$/.test(entry.name) && !composition.includes(full)) {
          const text = fs.readFileSync(full, 'utf8');
          if (/from\s+['"][^'"]*(modules\/analytics|\.\.\/analytics)(\/[^'"]*)?['"]/.test(text)) offenders.push(full);
        }
      }
    };
    walk(src);
    expect(offenders).toEqual([]);
    expect(fs.readFileSync(path.join(src, 'app.module.ts'), 'utf8')).toContain("from './modules/analytics'");
  });

  it('has no HTTP routes yet (the analytics operations stay planned until AN-5…AN-9)', () => {
    expect(Reflect.getMetadata('controllers', AnalyticsModule) ?? []).toEqual([]);
  });
});
