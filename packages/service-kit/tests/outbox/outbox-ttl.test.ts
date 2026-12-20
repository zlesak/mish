import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoDBContainer, type StartedMongoDBContainer } from '@testcontainers/mongodb';
import { MongoClient, type Db } from 'mongodb';
import { DomainEventPublisher, OUTBOX_COLLECTION, type OutboxDocument } from '../../src/events/events';
import { captureLogger, ciMs } from '../../src/testing';
import { MONGO_IMAGE } from '../../src/testing/mongo';
import { OutboxRelay } from '../../src/outbox/relay';

// #317 acceptance: Mongo's TTL monitor really deletes an old dead entry and keeps a fresh one. The monitor normally runs
// every 60 s; this file lowers ttlMonitorSleepSecs to 1 on its OWN container (never the shared one, nor
// MISH_TEST_MONGO_URL), so no other suite's TTL indexes start firing early.
const DAY_MS = 24 * 3600 * 1000;
// With a 1 s monitor sleep a pass comes every ~1 s; 20 s leaves room for a slow CI runner. The test's own timeout covers
// both waits (explicit, so the 5 s default does not cut a wait short and turn a slow pass into a flaky failure).
const POLL_MS = ciMs(20_000);
let container: StartedMongoDBContainer;
let client: MongoClient;
let db: Db;

beforeAll(async () => {
  container = await new MongoDBContainer(MONGO_IMAGE).start();
  client = new MongoClient(`${container.getConnectionString()}?directConnection=true`);
  await client.connect();
  await client.db('admin').command({ setParameter: 1, ttlMonitorSleepSecs: 1 });
  db = client.db('ttl');
}, 120_000);
afterAll(async () => {
  await client?.close();
  await container?.stop();
});

const ttlPasses = async () =>
  ((await client.db('admin').command({ serverStatus: 1 })) as { metrics: { ttl: { passes: number } } }).metrics.ttl
    .passes;
const outbox = () => db.collection<OutboxDocument>(OUTBOX_COLLECTION);

async function publish(id: string): Promise<string> {
  const session = client.startSession();
  try {
    let eventId = '';
    await session.withTransaction(async () => {
      const envelope = await new DomainEventPublisher(db).publish(session, {
        type: 'ModelProcessed',
        version: 1,
        aggregate: { type: 'model', id },
        data: { id },
      });
      eventId = envelope.eventId;
    });
    return eventId;
  } finally {
    await session.endSession();
  }
}

describe('dead-letter TTL with a real TTL monitor (#317 acceptance)', () => {
  it('an entry dead longer than the limit is deleted; a fresh dead entry and an old pending entry stay', async () => {
    const relay = new OutboxRelay(client, db, captureLogger().logger, { maxAttempts: 1, deadRetentionDays: 1 });
    await relay.ensureIndexes();
    relay.register({ name: 'broken', types: ['*'], handle: () => Promise.reject(new Error('poison')) });

    const old = await publish('old');
    const fresh = await publish('fresh');
    await relay.drain(); // both dead-lettered through the relay, deadAt = now
    expect(await outbox().countDocuments({ status: 'dead', deadAt: { $type: 'date' } })).toBe(2);
    // Dead two days ago, past the 1-day limit.
    await outbox().updateOne({ _id: old }, { $set: { deadAt: new Date(Date.now() - 2 * DAY_MS) } });
    // Redelivered by the operator: back to pending, still carrying an old deadAt; the partial index must skip it.
    const redelivered = await publish('redelivered');
    await outbox().updateOne(
      { _id: redelivered },
      { $set: { deadAt: new Date(Date.now() - 2 * DAY_MS), createdAt: new Date(Date.now() - 2 * DAY_MS) } },
    );

    await expect.poll(async () => outbox().countDocuments({ _id: old }), { timeout: POLL_MS, interval: 250 }).toBe(0);
    // Wait for one more complete monitor pass, so "still there" is not just "not looked at yet".
    const passes = await ttlPasses();
    await expect.poll(ttlPasses, { timeout: POLL_MS, interval: 250 }).toBeGreaterThan(passes + 1);
    expect(await outbox().findOne({ _id: fresh })).toMatchObject({ status: 'dead' });
    expect(await outbox().findOne({ _id: redelivered })).toMatchObject({ status: 'pending' });
  }, 60_000);
});
