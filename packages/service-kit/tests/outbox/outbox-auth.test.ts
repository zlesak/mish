import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { MongoClient, MongoServerError, type Db } from 'mongodb';
import { OUTBOX_COLLECTION } from '../../src/events/events';
import { captureLogger, ciMs } from '../../src/testing';
import { MONGO_IMAGE } from '../../src/testing/mongo';
import { CONSUMED_COLLECTION, DEAD_TTL_INDEX, OutboxRelay } from '../../src/outbox/relay';

// #317 (DEVCR round 1, finding 1): the app connects with readWrite on its own database only (infra/mongo/
// init-app-user.js, T-B3-03), which has no collMod. Changing OUTBOX_DEAD_RETENTION_DAYS must still work for that user.
// The shared Testcontainers replica set has no auth, so this file starts its own auth-enabled standalone Mongo
// (ensureIndexes needs no transactions).
const DAY_S = 24 * 3600;
let container: StartedTestContainer;
let root: MongoClient;
let app: MongoClient;
let db: Db;

async function connectWithRetry(url: string): Promise<MongoClient> {
  // The image's entrypoint runs mongod twice (once to create the root user), so the port can answer before auth is
  // ready: retry within a bound instead of waiting a fixed time.
  const until = Date.now() + ciMs(60_000);
  for (;;) {
    const client = new MongoClient(url, { serverSelectionTimeoutMS: 2_000 });
    try {
      await client.connect();
      await client.db('admin').command({ ping: 1 });
      return client;
    } catch (e) {
      await client.close().catch(() => undefined);
      if (Date.now() > until) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

beforeAll(async () => {
  container = await new GenericContainer(MONGO_IMAGE)
    .withEnvironment({ MONGO_INITDB_ROOT_USERNAME: 'root', MONGO_INITDB_ROOT_PASSWORD: 'test-only-root' })
    .withExposedPorts(27017)
    .start();
  const host = `${container.getHost()}:${container.getMappedPort(27017)}`;
  root = await connectWithRetry(`mongodb://root:test-only-root@${host}/?directConnection=true`);
  // Exactly what infra/mongo/init-app-user.js creates.
  await root.db('mish').command({
    createUser: 'app',
    pwd: 'test-only-app',
    roles: [{ role: 'readWrite', db: 'mish' }],
  });
  app = new MongoClient(`mongodb://app:test-only-app@${host}/mish?directConnection=true&authSource=mish`);
  await app.connect();
  db = app.db();
}, 120_000);
afterAll(async () => {
  await app?.close();
  await root?.close();
  await container?.stop();
});

const deadTtl = async () => (await db.collection(OUTBOX_COLLECTION).indexes()).find((i) => i.name === DEAD_TTL_INDEX);

describe('dead TTL index as the readWrite app user (#317, T-B3-03)', () => {
  it('the app user really has no collMod (so this file tests the deployed situation)', async () => {
    await new OutboxRelay(app, db, captureLogger().logger).ensureIndexes();
    const err = await db
      .command({ collMod: OUTBOX_COLLECTION, index: { name: DEAD_TTL_INDEX, expireAfterSeconds: 60 } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MongoServerError);
    expect((err as MongoServerError).code).toBe(13); // Unauthorized
  });

  it('a changed OUTBOX_DEAD_RETENTION_DAYS is applied on the next start, without a warning, and the later indexes exist', async () => {
    await new OutboxRelay(app, db, captureLogger().logger).ensureIndexes();
    expect((await deadTtl())?.expireAfterSeconds).toBe(365 * DAY_S);
    await db.collection(CONSUMED_COLLECTION).dropIndexes();

    const log = captureLogger();
    await new OutboxRelay(app, db, log.logger, { deadRetentionDays: 90 }).ensureIndexes();
    expect(await deadTtl()).toMatchObject({
      key: { deadAt: 1 },
      expireAfterSeconds: 90 * DAY_S,
      partialFilterExpression: { status: 'dead' },
    });
    expect(log.lines().filter((l) => l['log.level'] !== 'info')).toEqual([]);
    expect(await db.collection(CONSUMED_COLLECTION).indexes()).toContainEqual(
      expect.objectContaining({ key: { at: 1 } }),
    );
  });
});
