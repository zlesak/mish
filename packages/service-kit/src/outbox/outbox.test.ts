import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MongoClient, type ClientSession } from 'mongodb';
import {
  DomainEventPublisher,
  OUTBOX_COLLECTION,
  OutsideTransactionError,
  type EventEnvelope,
  type OutboxDocument,
} from '../events/events';
import { requestContext } from '../logging/context';
import { captureLogger } from '../testing';
import { testDatabase, type TestDatabase } from '../testing/mongo';
import { CONSUMED_COLLECTION, OutboxRelay, type EventConsumer } from './relay';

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
