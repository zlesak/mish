import { getEventListeners } from 'node:events';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { MongoClient, type ClientSession, type Db } from 'mongodb';
import {
  DomainEventPublisher,
  OUTBOX_COLLECTION,
  OutsideTransactionError,
  type EventEnvelope,
  type OutboxDocument,
} from '../../src/events/events';
import { MalformedEventError } from '../../src/events/contracts';
import { requestContext } from '../../src/logging/context';
import { captureLogger } from '../../src/testing';
import { testDatabase, type TestDatabase } from '../../src/testing/mongo';
import {
  CONSUMED_COLLECTION,
  DEAD_TTL_INDEX,
  OUTBOX_DEAD_RETENTION_DAYS_DEFAULT,
  OutboxRelay,
  type EventConsumer,
} from '../../src/outbox/relay';

// Integration tests on a Testcontainers Mongo replica set (W7 Done: "rollback = no event; relay restart in the middle =
// the consumer processes the event exactly once"). AS-03, AS-04, T-B3-04.
let t: TestDatabase;
let publisher: DomainEventPublisher;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  publisher = new DomainEventPublisher(t.db);
  await new OutboxRelay(t.client, t.db, captureLogger().logger).ensureIndexes();
});
afterAll(() => t.close());
beforeEach(async () => {
  for (const c of [OUTBOX_COLLECTION, CONSUMED_COLLECTION, 'models', 'effects'])
    await t.db.collection(c).deleteMany({});
});

const event = (id: string) => ({ type: 'ModelProcessed', version: 1, aggregate: { type: 'model', id }, data: { id } });

/** Writes a model and its event in one transaction, like a module would. */
async function writeModel(id: string, fail = false): Promise<void> {
  const session = t.client.startSession();
  try {
    await session.withTransaction(async () => {
      await t.db.collection('models').insertOne({ _id: id as never }, { session });
      await publisher.publish(session, event(id));
      if (fail) throw new Error('domain rule failed after the event was written');
    });
  } finally {
    await session.endSession();
  }
}

/** A consumer that records each applied event in `effects` through the session (so dedup and effect commit together). */
function counting(name: string, onHandle?: (e: EventEnvelope, s: ClientSession) => Promise<void>): EventConsumer {
  return {
    name,
    types: ['ModelProcessed'],
    handle: async (e, session) => {
      await onHandle?.(e, session);
      await t.db
        .collection('effects')
        .updateOne({ _id: `${name}:${e.aggregate.id}` as never }, { $inc: { n: 1 } }, { upsert: true, session });
    },
  };
}

const effects = async (name: string, id: string) =>
  ((await t.db.collection('effects').findOne({ _id: `${name}:${id}` as never })) as { n?: number } | null)?.n ?? 0;
const outbox = () => t.db.collection<OutboxDocument>(OUTBOX_COLLECTION);

describe('DomainEventPublisher (AS-03)', () => {
  it('commits the event with the data: envelope with eventId, type, version, occurredAt, correlationId', async () => {
    await requestContext.run({ traceId: 'req-42' }, () => writeModel('m1'));
    const docs = await outbox().find().toArray();
    expect(docs).toHaveLength(1);
    expect(docs[0]?.status).toBe('pending');
    expect(docs[0]?.envelope).toEqual({
      eventId: docs[0]?._id,
      type: 'ModelProcessed',
      version: 1,
      occurredAt: expect.any(Date),
      correlationId: 'req-42',
      aggregate: { type: 'model', id: 'm1' },
      data: { id: 'm1' },
    });
  });

  it('a rolled-back transaction leaves no event in the outbox (and no data)', async () => {
    await expect(writeModel('m2', true)).rejects.toThrow('domain rule failed');
    expect(await outbox().countDocuments()).toBe(0);
    expect(await t.db.collection('models').countDocuments()).toBe(0);
  });

  it("writes through the session's own client: a transaction of the worker's pool (bulkhead) commits its event with its data", async () => {
    // Job handlers run their transaction on the worker's own MongoClient (KIT_WORKER_MONGO), not the request client the
    // publisher was built with; the driver refuses a session of another client (AN-3: the close job of an attempt).
    const worker = new MongoClient(t.url, { maxPoolSize: 2 });
    await worker.connect();
    try {
      const write = async (fail: boolean) => {
        const session = worker.startSession();
        try {
          await session.withTransaction(async () => {
            await worker
              .db()
              .collection('models')
              .insertOne({ _id: `w-${String(fail)}` as never }, { session });
            await publisher.publish(session, event(`w-${String(fail)}`));
            if (fail) throw new Error('rolled back after the event');
          });
        } finally {
          await session.endSession();
        }
      };
      await write(false);
      await expect(write(true)).rejects.toThrow('rolled back');
      const ids = (await t.db.collection<OutboxDocument>(OUTBOX_COLLECTION).find().toArray()).map(
        (d) => d.envelope.aggregate.id,
      );
      expect(ids).toEqual(['w-false']);
      expect(await t.db.collection('models').countDocuments()).toBe(1);
    } finally {
      await worker.close();
    }
  });

  it('refuses to publish outside a transaction', async () => {
    const session = t.client.startSession();
    try {
      await expect(publisher.publish(session, event('m3'))).rejects.toBeInstanceOf(OutsideTransactionError);
    } finally {
      await session.endSession();
    }
    expect(await outbox().countDocuments()).toBe(0);
  });

  it('refuses an envelope without a valid type or version', async () => {
    const session = t.client.startSession();
    try {
      await expect(
        session.withTransaction(() => publisher.publish(session, { ...event('m4'), type: 'model processed' })),
      ).rejects.toThrow();
      await expect(
        session.withTransaction(() => publisher.publish(session, { ...event('m4'), version: 0 })),
      ).rejects.toThrow();
    } finally {
      await session.endSession();
    }
  });
});

describe('OutboxRelay (AS-04, T-B3-04)', () => {
  it('delivers a committed event to the interested consumers and marks it published', async () => {
    const relay = new OutboxRelay(t.client, t.db, captureLogger().logger);
    relay.register(counting('search-index'));
    relay.register({ name: 'other', types: ['ChapterPublished'], handle: () => Promise.reject(new Error('not mine')) });
    await writeModel('m1');
    expect(await relay.drain()).toBe(1);
    expect(await effects('search-index', 'm1')).toBe(1);
    expect((await outbox().findOne())?.status).toBe('published');
  });

  it('relay crash after the consumer committed but before "published": the next relay redelivers, the consumer applies it once', async () => {
    await writeModel('m1');
    const first = new OutboxRelay(t.client, t.db, captureLogger().logger, { owner: 'first' });
    first.register(counting('search-index'));
    await first.drain();
    // What the database looks like when the process died right after the consumer's commit: still pending, lease held
    // by the dead relay and already expired.
    await outbox().updateMany(
      {},
      { $set: { status: 'pending', leaseOwner: 'first', leaseUntil: new Date(Date.now() - 1) } },
    );

    const second = new OutboxRelay(t.client, t.db, captureLogger().logger, { owner: 'second' });
    second.register(counting('search-index'));
    expect(await second.drain()).toBe(1);
    expect(await effects('search-index', 'm1')).toBe(1);
    expect((await outbox().findOne())?.status).toBe('published');
  });

  it('relay process killed while the consumer runs: its transaction dies with it, the takeover after the lease applies the event once', async () => {
    await writeModel('m1');
    // The first relay has its own connection, which we kill mid-delivery, like a crashed process.
    const dying = new MongoClient(t.url);
    await dying.connect();
    let inConsumer!: (session: ClientSession) => void;
    const started = new Promise<ClientSession>((resolve) => (inConsumer = resolve));
    const first = new OutboxRelay(dying, dying.db(), captureLogger().logger, { owner: 'first', leaseMs: 300 });
    first.register({
      name: 'search-index',
      types: ['ModelProcessed'],
      handle: async (_e, session) => {
        // Write the effect, then hang: the process dies before the transaction commits.
        await dying
          .db()
          .collection('effects')
          .insertOne({ _id: 'search-index:partial' as never }, { session });
        inConsumer(session);
        await new Promise(() => undefined);
      },
    });
    void first.runOnce().catch(() => undefined);
    const session = await started;
    // A dead process: its connections drop and the server aborts its sessions' transactions (in production after
    // transactionLifetimeLimitSeconds; here at once).
    await t.client.db('admin').command({ killSessions: [session.id] });
    await dying.close(true);

    await new Promise((r) => setTimeout(r, 350)); // the dead relay's lease expires
    const second = new OutboxRelay(t.client, t.db, captureLogger().logger, { owner: 'second' });
    second.register(counting('search-index'));
    expect(await second.drain()).toBe(1);
    expect(await effects('search-index', 'm1')).toBe(1);
    expect(await t.db.collection('effects').countDocuments({ _id: 'search-index:partial' as never })).toBe(0);
    expect((await outbox().findOne())?.status).toBe('published');
  });

  it('a live lease keeps a second relay away (no parallel delivery of one event)', async () => {
    await writeModel('m1');
    await outbox().updateMany({}, { $set: { leaseOwner: 'other', leaseUntil: new Date(Date.now() + 60_000) } });
    const relay = new OutboxRelay(t.client, t.db, captureLogger().logger);
    relay.register(counting('search-index'));
    expect(await relay.drain()).toBe(0);
    expect(await effects('search-index', 'm1')).toBe(0);
  });

  it('when one consumer fails, the retry does not re-apply the consumers that already succeeded', async () => {
    await writeModel('m1');
    let failures = 1;
    const relay = new OutboxRelay(t.client, t.db, captureLogger().logger, { backoffBaseMs: 1 });
    relay.register(counting('a'));
    relay.register(
      counting('b', async () => {
        if (failures-- > 0) throw new Error('transient');
      }),
    );
    await relay.runOnce();
    expect((await outbox().findOne())?.attempts).toBe(1);
    await new Promise((r) => setTimeout(r, 10));
    await relay.drain();
    expect(await effects('a', 'm1')).toBe(1);
    expect(await effects('b', 'm1')).toBe(1);
    expect((await outbox().findOne())?.status).toBe('published');
  });

  it('a duplicate delivery of the same eventId is ignored by the consumer', async () => {
    await writeModel('m1');
    const relay = new OutboxRelay(t.client, t.db, captureLogger().logger);
    relay.register(counting('search-index'));
    await relay.drain();
    // Redeliver the same envelope three more times (at-least-once delivery).
    for (let i = 0; i < 3; i++) {
      await outbox().updateMany({}, { $set: { status: 'pending' } });
      await relay.drain();
    }
    expect(await effects('search-index', 'm1')).toBe(1);
  });

  it('a consumer that keeps failing dead-letters the event after maxAttempts, with an error log line for the alert', async () => {
    await writeModel('m1');
    const log = captureLogger();
    const relay = new OutboxRelay(t.client, t.db, log.logger, { maxAttempts: 3, backoffBaseMs: 1 });
    relay.register({ name: 'broken', types: ['*'], handle: () => Promise.reject(new Error('poison')) });
    for (let i = 0; i < 3; i++) {
      await relay.runOnce();
      await new Promise((r) => setTimeout(r, 10));
    }
    const doc = await outbox().findOne();
    expect(doc?.status).toBe('dead');
    expect(doc?.attempts).toBe(3);
    expect(await relay.drain()).toBe(0);
    expect(log.lines()).toContainEqual(
      expect.objectContaining({ 'log.level': 'error', 'event.dataset': 'mish.outbox', 'event.action': 'dead-letter' }),
    );
  });

  it('a malformed event is dead-lettered at once with its paths, never its data, and blocks nothing behind it', async () => {
    await writeModel('secret-value');
    await writeModel('m2');
    const log = captureLogger();
    const relay = new OutboxRelay(t.client, t.db, log.logger);
    relay.register(
      counting('reader', async (e) => {
        if (e.aggregate.id === 'secret-value') throw new MalformedEventError(e.type, e.eventId, ['data.id']);
      }),
    );
    expect(await relay.drain()).toBe(2);
    const dead = await outbox().findOne({ 'envelope.aggregate.id': 'secret-value' });
    expect(dead).toMatchObject({ status: 'dead', attempts: 1, deadAt: expect.any(Date) });
    expect(await effects('reader', 'm2')).toBe(1);
    expect(log.lines()).toContainEqual(
      expect.objectContaining({
        'log.level': 'error',
        'event.action': 'dead-letter',
        'mish.event.id': dead?._id,
        'mish.event.type': 'ModelProcessed',
        'error.message': `MalformedEventError: ModelProcessed ${dead?._id}: malformed event at data.id`,
      }),
    );
    expect(log.raw()).not.toContain('secret-value');
  });

  it('start/stop runs the loop in the background', async () => {
    const relay = new OutboxRelay(t.client, t.db, captureLogger().logger, { pollMs: 10 });
    relay.register(counting('search-index'));
    relay.start();
    await writeModel('m1');
    await expect.poll(() => effects('search-index', 'm1'), { timeout: 5_000 }).toBe(1);
    await relay.stop();
  });

  it('P-R1: a duplicate key from the consumer’s own write is a failed delivery: retried, then dead-lettered with the alert (DEVCR M3)', async () => {
    await t.db.collection('effects').insertOne({ _id: 'taken' as never });
    await writeModel('m1');
    const log = captureLogger();
    const relay = new OutboxRelay(t.client, t.db, log.logger, { maxAttempts: 2, backoffBaseMs: 1 });
    let calls = 0;
    relay.register({
      name: 'clashing',
      types: ['*'],
      handle: async (_e, session) => {
        calls++;
        await t.db.collection('effects').insertOne({ _id: 'taken' as never }, { session });
      },
    });
    await relay.runOnce();
    expect(await outbox().findOne()).toMatchObject({ status: 'pending', attempts: 1 });
    await new Promise((r) => setTimeout(r, 10));
    await relay.runOnce();
    expect(calls).toBe(2);
    expect(await outbox().findOne()).toMatchObject({ status: 'dead', attempts: 2 });
    expect(await t.db.collection(CONSUMED_COLLECTION).countDocuments()).toBe(0);
    expect(log.lines()).toContainEqual(
      expect.objectContaining({ 'log.level': 'error', 'event.action': 'dead-letter' }),
    );
  });

  it('two relays delivering the same event at the same time: the consumer applies it once, nothing fails', async () => {
    await writeModel('m1');
    const log = captureLogger();
    const slow = () =>
      counting('search-index', async () => {
        await new Promise((r) => setTimeout(r, 50)); // both transactions overlap
      });
    const a = new OutboxRelay(t.client, t.db, log.logger, { owner: 'a', leaseMs: 1 });
    const b = new OutboxRelay(t.client, t.db, log.logger, { owner: 'b', leaseMs: 1 });
    a.register(slow());
    b.register(slow());
    const first = a.runOnce();
    await new Promise((r) => setTimeout(r, 5)); // a's lease (1 ms) has expired: b takes the same event
    await Promise.all([first, b.runOnce()]);
    expect(await effects('search-index', 'm1')).toBe(1);
    expect(log.lines().filter((l) => l['log.level'] !== 'info')).toEqual([]);
  });
});

describe('dead-letter retention (#317, T-AN-R10, T-B3-06)', () => {
  const DAY_S = 24 * 3600;
  const deadTtl = async () => (await outbox().indexes()).find((i) => i.name === DEAD_TTL_INDEX);

  /** Dead-letters one ModelProcessed event (maxAttempts 1) and returns its outbox entry. */
  async function deadLetter(id: string) {
    await writeModel(id);
    await failingRelay().runOnce();
    return outbox().findOne({ 'envelope.aggregate.id': id });
  }

  /** A relay whose only consumer always fails, dead-lettering at the first failure. */
  function failingRelay(): OutboxRelay {
    const relay = new OutboxRelay(t.client, t.db, captureLogger().logger, { maxAttempts: 1 });
    relay.register({ name: 'broken', types: ['*'], handle: () => Promise.reject(new Error('poison')) });
    return relay;
  }

  it('dead entries expire: a TTL index on deadAt, only over dead entries, after the default of 365 days', async () => {
    expect(OUTBOX_DEAD_RETENTION_DAYS_DEFAULT).toBe(365);
    expect(await deadTtl()).toMatchObject({
      key: { deadAt: 1 },
      expireAfterSeconds: 365 * DAY_S,
      partialFilterExpression: { status: 'dead' },
    });
    // Exactly status = dead: a redelivered entry (status back to pending) or a published one must not expire through it.
    expect((await deadTtl())?.partialFilterExpression).toEqual({ status: 'dead' });
  });

  it('the dead-letter stamps deadAt (when it died, not when it was written); pending and published entries carry none', async () => {
    await writeModel('ok');
    const relay = new OutboxRelay(t.client, t.db, captureLogger().logger);
    relay.register(counting('search-index'));
    await relay.drain();
    await writeModel('poison');
    // Written a day ago (e.g. it waited while the relay was down): deadAt must still be the time it died.
    const dayAgo = new Date(Date.now() - DAY_S * 1000);
    await outbox().updateOne({ 'envelope.aggregate.id': 'poison' }, { $set: { createdAt: dayAgo } });
    const before = Date.now();
    await failingRelay().runOnce();
    const dead = await outbox().findOne({ 'envelope.aggregate.id': 'poison' });
    expect(dead?.status).toBe('dead');
    expect(dead?.deadAt).toBeInstanceOf(Date);
    expect(dead!.deadAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(await outbox().findOne({ 'envelope.aggregate.id': 'ok' })).toMatchObject({ status: 'published' });
    expect((await outbox().findOne({ 'envelope.aggregate.id': 'ok' }))?.deadAt).toBeUndefined();
    await writeModel('waiting');
    expect((await outbox().findOne({ 'envelope.aggregate.id': 'waiting' }))?.deadAt).toBeUndefined();
  });

  it('runbook redelivery (status pending, attempts 0): delivered and published, or dead again with a new deadAt', async () => {
    const redeliver = (id: string) =>
      outbox().updateOne({ 'envelope.aggregate.id': id }, { $set: { status: 'pending', attempts: 0 } });
    await deadLetter('fixed');
    await deadLetter('still-broken');
    // Both died a day ago, so a re-death that kept the old stamp would be visible (and deleted early by the TTL).
    const dayAgo = new Date(Date.now() - DAY_S * 1000);
    await outbox().updateMany({ status: 'dead' }, { $set: { deadAt: dayAgo } });

    await redeliver('fixed');
    const working = new OutboxRelay(t.client, t.db, captureLogger().logger);
    working.register(counting('search-index'));
    expect(await working.drain()).toBe(1);
    expect(await effects('search-index', 'fixed')).toBe(1);
    expect(await outbox().findOne({ 'envelope.aggregate.id': 'fixed' })).toMatchObject({
      status: 'published',
      publishedAt: expect.any(Date),
    });

    await redeliver('still-broken');
    const before = Date.now();
    expect(await failingRelay().drain()).toBe(1);
    const again = await outbox().findOne({ 'envelope.aggregate.id': 'still-broken' });
    expect(again).toMatchObject({ status: 'dead', attempts: 1 });
    expect(again!.deadAt!.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('a changed OUTBOX_DEAD_RETENTION_DAYS replaces the existing index on the next start, and the other indexes still get created', async () => {
    try {
      await new OutboxRelay(t.client, t.db, captureLogger().logger, { deadRetentionDays: 30 }).ensureIndexes();
      expect(await deadTtl()).toMatchObject({
        expireAfterSeconds: 30 * DAY_S,
        partialFilterExpression: { status: 'dead' },
      });
      await t.db.collection(CONSUMED_COLLECTION).dropIndexes();
      const log = captureLogger();
      await new OutboxRelay(t.client, t.db, log.logger, { deadRetentionDays: 90 }).ensureIndexes();
      expect((await deadTtl())?.expireAfterSeconds).toBe(90 * DAY_S);
      expect(log.lines().filter((l) => l['log.level'] !== 'info')).toEqual([]);
      // The consumed TTL comes after the outbox indexes: a conflict on the dead TTL must not stop it.
      expect(await t.db.collection(CONSUMED_COLLECTION).indexes()).toContainEqual(
        expect.objectContaining({ key: { at: 1 } }),
      );
    } finally {
      await new OutboxRelay(t.client, t.db, captureLogger().logger).ensureIndexes();
    }
    expect((await deadTtl())?.expireAfterSeconds).toBe(365 * DAY_S);
  });

  it('two instances starting with a new value at once both succeed and leave one index with the new expiry', async () => {
    try {
      const log = captureLogger();
      const starts = Array.from({ length: 4 }, () =>
        new OutboxRelay(t.client, t.db, log.logger, { deadRetentionDays: 60 }).ensureIndexes(),
      );
      await Promise.all(starts);
      expect((await deadTtl())?.expireAfterSeconds).toBe(60 * DAY_S);
      expect(log.lines().filter((l) => l['log.level'] !== 'info')).toEqual([]);
    } finally {
      await new OutboxRelay(t.client, t.db, captureLogger().logger).ensureIndexes();
    }
  });

  it('another instance dropping the old index first (IndexNotFound on our drop) is no error', async () => {
    // The outbox collection's dropIndex drops the index once more before ours: exactly what a faster instance does.
    const outboxOf = (db: Db) => {
      const c = db.collection(OUTBOX_COLLECTION);
      return new Proxy(c, {
        get: (target, prop) =>
          prop === 'dropIndex'
            ? async (name: string) => {
                await target.dropIndex(name);
                return target.dropIndex(name);
              }
            : (Reflect.get(target, prop) as unknown),
      });
    };
    const racing = new Proxy(t.db, {
      get: (target, prop) =>
        prop === 'collection'
          ? (name: string) => (name === OUTBOX_COLLECTION ? outboxOf(target) : target.collection(name))
          : (Reflect.get(target, prop) as unknown),
    });
    try {
      const log = captureLogger();
      await new OutboxRelay(t.client, racing, log.logger, { deadRetentionDays: 45 }).ensureIndexes();
      expect((await deadTtl())?.expireAfterSeconds).toBe(45 * DAY_S);
      expect(log.lines().filter((l) => l['log.level'] !== 'info')).toEqual([]);
    } finally {
      await new OutboxRelay(t.client, t.db, captureLogger().logger).ensureIndexes();
    }
  });

  it('a dead TTL index that cannot be created is a warning, not a failed start: the consumed TTL is still created', async () => {
    const log = captureLogger();
    try {
      // Same name, another key: createIndex fails with IndexKeySpecsConflict (86), which nothing here repairs.
      await outbox().dropIndex(DEAD_TTL_INDEX);
      await outbox().createIndex({ createdAt: 1 }, { name: DEAD_TTL_INDEX }, undefined);
      await t.db.collection(CONSUMED_COLLECTION).dropIndexes();
      await expect(new OutboxRelay(t.client, t.db, log.logger).ensureIndexes()).resolves.toBeUndefined();
      expect(await t.db.collection(CONSUMED_COLLECTION).indexes()).toContainEqual(
        expect.objectContaining({ key: { at: 1 } }),
      );
      expect(log.lines()).toContainEqual(
        expect.objectContaining({
          'log.level': 'warn',
          'event.dataset': 'mish.outbox',
          'event.action': 'dead-ttl-index-failed',
        }),
      );
    } finally {
      await outbox().dropIndex(DEAD_TTL_INDEX);
      await new OutboxRelay(t.client, t.db, captureLogger().logger).ensureIndexes();
    }
    expect((await deadTtl())?.expireAfterSeconds).toBe(365 * DAY_S);
  });

  it('refuses a retention outside 1..395 days (the learning events in the outbox are kept 395 days at most, R73)', () => {
    const relay = (days: number) =>
      new OutboxRelay(t.client, t.db, captureLogger().logger, { deadRetentionDays: days });
    expect(() => relay(396)).toThrow(/deadRetentionDays/);
    expect(() => relay(0)).toThrow(/deadRetentionDays/);
    expect(() => relay(1.5)).toThrow(/deadRetentionDays/);
    expect(() => relay(395)).not.toThrow();
  });
});

describe('OutboxRelay idle wait (#521)', () => {
  const abortListeners = (r: OutboxRelay) => getEventListeners(r['stopping']!.signal, 'abort').length;

  it('many idle waits keep no abort listener behind', async () => {
    const relay = new OutboxRelay(t.client, t.db, captureLogger().logger, { pollMs: 2 });
    const atPoll: number[] = [];
    const runOnce = relay.runOnce.bind(relay);
    vi.spyOn(relay, 'runOnce').mockImplementation(() => {
      atPoll.push(abortListeners(relay));
      return runOnce();
    });
    relay.start();
    try {
      await expect.poll(() => atPoll.length, { timeout: 10_000 }).toBeGreaterThan(30);
      expect(new Set(atPoll)).toEqual(new Set([0]));
    } finally {
      await relay.stop();
    }
  });

  it('stop() ends a wait at once and leaves no listener', async () => {
    const relay = new OutboxRelay(t.client, t.db, captureLogger().logger, { pollMs: 600_000 });
    relay.start();
    await expect.poll(() => abortListeners(relay), { interval: 5 }).toBe(1);
    await relay.stop();
    expect(abortListeners(relay)).toBe(0);
  });
});
