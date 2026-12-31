import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ciMs } from '@mish/service-kit/testing';
import { withDatabase } from '@mish/service-kit/testing/mongo';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  CHANGELOG_COLLECTION,
  LOCK_COLLECTION,
  MIGRATIONS_DIR,
  runMigrations,
} from '../../src/migrations/run-migrations';

// Index migrations run at app start, before the app listens (W11, ADR 0004 R7: migrate-mongo), against the replica set
// of the Testcontainers globalSetup (@mish/service-kit/testing/mongo, vitest.config.mts); each test takes a fresh
// database, dropped at the end.
let client: MongoClient;
const used: string[] = [];

beforeAll(async () => {
  client = await new MongoClient(inject('mongoUrl')).connect();
});

afterAll(async () => {
  for (const name of used) await client.db(name).dropDatabase();
  await client.close();
});

let counter = 0;
function database(): { url: string; name: string } {
  const name = `t_migrations_${process.pid}_${++counter}`;
  used.push(name);
  return { url: withDatabase(inject('mongoUrl'), name), name };
}

describe('runMigrations (the real migrations of apps/api/migrations)', () => {
  it('applies every pending migration once and records it', async () => {
    const { url, name } = database();
    const applied = await runMigrations({ url });
    expect(applied.length).toBeGreaterThan(0);
    const changelog = await client.db(name).collection(CHANGELOG_COLLECTION).find().toArray();
    expect(changelog.map((c) => c['fileName'])).toEqual(applied);
  });

  it('is idempotent: a second start applies nothing and leaves no lock behind', async () => {
    const { url, name } = database();
    await runMigrations({ url });
    expect(await runMigrations({ url })).toEqual([]);
    expect(await client.db(name).collection(CHANGELOG_COLLECTION).countDocuments()).toBeGreaterThan(0);
    expect(await client.db(name).collection(LOCK_COLLECTION).countDocuments()).toBe(0);
  });

  it('the first migration makes a migration name unique in the changelog (a racing second app cannot apply it twice)', async () => {
    const { url, name } = database();
    await runMigrations({ url });
    const indexes = await client.db(name).collection(CHANGELOG_COLLECTION).indexes();
    expect(indexes.find((i) => i.unique && i.key['fileName'] === 1)).toBeDefined();
  });
});

describe('runMigrations (fixture migrations)', () => {
  const fixtureDir = (files: Record<string, string>): string => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mish-migrations-'));
    for (const [file, body] of Object.entries(files)) writeFileSync(path.join(dir, file), body);
    return dir;
  };

  it('runs migrations in file-name order and a later start only the new one', async () => {
    const { url, name } = database();
    const dir = fixtureDir({
      '20260101000000-a.cjs': `module.exports = { up: (db) => db.collection('order').insertOne({ n: 1 }), down: () => {} };`,
      '20260102000000-b.cjs': `module.exports = { up: (db) => db.collection('order').insertOne({ n: 2 }), down: () => {} };`,
    });
    expect(await runMigrations({ url, migrationsDir: dir })).toEqual(['20260101000000-a.cjs', '20260102000000-b.cjs']);
    writeFileSync(
      path.join(dir, '20260103000000-c.cjs'),
      `module.exports = { up: (db) => db.collection('order').insertOne({ n: 3 }), down: () => {} };`,
    );
    expect(await runMigrations({ url, migrationsDir: dir })).toEqual(['20260103000000-c.cjs']);
    const order = await client.db(name).collection('order').find().sort({ _id: 1 }).toArray();
    expect(order.map((d) => d['n'])).toEqual([1, 2, 3]);
  });

  it('a failing migration rejects (the app must not start), is not recorded and releases the lock', async () => {
    const { url, name } = database();
    const dir = fixtureDir({
      '20260101000000-bad.cjs': `module.exports = { up: async () => { throw new Error('boom'); }, down: () => {} };`,
    });
    await expect(runMigrations({ url, migrationsDir: dir })).rejects.toThrow(/20260101000000-bad.cjs: boom/);
    expect(await client.db(name).collection(CHANGELOG_COLLECTION).countDocuments()).toBe(0);
    expect(await client.db(name).collection(LOCK_COLLECTION).countDocuments()).toBe(0);
  });

  it('rejects when Mongo does not answer', async () => {
    await expect(runMigrations({ url: 'mongodb://127.0.0.1:9/mish', timeoutMs: 300 })).rejects.toThrow();
  });

  it('the shipped migrations directory is apps/api/migrations', () => {
    expect(path.relative(path.resolve(__dirname, '../..'), MIGRATIONS_DIR)).toBe('migrations');
  });
});

// DEVCR-V4 M2: a lock left by a start that died mid-migration must not keep any release from starting.
describe('runMigrations (the lock)', () => {
  const slow = (ms: number, n: number) =>
    `module.exports = { up: async (db) => { await new Promise((r) => setTimeout(r, ${ms}));
       await db.collection('slow').insertOne({ n: ${n} }); }, down: () => {} };`;
  const dirWith = (files: Record<string, string>): string => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mish-migrations-'));
    for (const [file, body] of Object.entries(files)) writeFileSync(path.join(dir, file), body);
    return dir;
  };
  const lockOf = (name: string) => client.db(name).collection<Record<string, unknown>>(LOCK_COLLECTION);
  const hold = (name: string, expiresAt: Date) =>
    lockOf(name).insertOne({ _id: 'migrations' as never, owner: 'other-host:1', createdAt: new Date(), expiresAt });

  it('with nothing pending, a start ignores a held lock and does not touch it (the previous release starts)', async () => {
    const { url, name } = database();
    await runMigrations({ url });
    await hold(name, new Date(Date.now() + 60_000));
    const started = Date.now();
    // #497: waiting for the lock would take the whole minute, far past any bound a loaded runner needs.
    expect(await runMigrations({ url, lockWaitMs: 60_000 })).toEqual([]);
    expect(Date.now() - started).toBeLessThan(ciMs(2_000));
    expect(await lockOf(name).findOne({})).toMatchObject({ owner: 'other-host:1' });
  });

  it('with migrations pending, waits for a live lock and then names the holder and the runbook', async () => {
    const { url, name } = database();
    await hold(name, new Date(Date.now() + 60_000));
    const started = Date.now();
    await expect(runMigrations({ url, lockWaitMs: 1_500, pollMs: 200 })).rejects.toThrow(
      /lock held by other-host:1.*docs\/runbooks\/deploy\.md/s,
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_400);
    expect(await lockOf(name).findOne({})).toMatchObject({ owner: 'other-host:1' });
    expect(await client.db(name).collection(CHANGELOG_COLLECTION).countDocuments()).toBe(0);
  });

  it('proceeds once the holder releases the lock while it waits', async () => {
    const { url, name } = database();
    await hold(name, new Date(Date.now() + 60_000));
    setTimeout(() => void lockOf(name).deleteMany({}), 700);
    expect((await runMigrations({ url, lockWaitMs: 10_000, pollMs: 100 })).length).toBeGreaterThan(0);
    expect(await lockOf(name).countDocuments()).toBe(0);
  });

  it('takes over an expired lease (the holder died) and applies the pending migrations', async () => {
    const { url, name } = database();
    await hold(name, new Date(Date.now() - 1_000));
    expect((await runMigrations({ url, lockWaitMs: 1_000 })).length).toBeGreaterThan(0);
    expect(await lockOf(name).countDocuments()).toBe(0);
  });

  it('treats a lock without a lease (written by an older release) as expired', async () => {
    const { url, name } = database();
    await lockOf(name).insertOne({ _id: 'migrations' as never, createdAt: new Date() });
    expect((await runMigrations({ url, lockWaitMs: 1_000 })).length).toBeGreaterThan(0);
  });

  // DEVCR-V4 r2-n3: round-1 code created a TTL index (300 s) on the lock; it would delete a renewed lease.
  it('drops the TTL index older code put on the lock collection', async () => {
    const { url, name } = database();
    await lockOf(name).createIndex({ createdAt: 1 }, { expireAfterSeconds: 300 }, undefined);
    await runMigrations({ url });
    const indexes = await lockOf(name).indexes();
    expect(indexes.filter((i) => i.expireAfterSeconds !== undefined)).toEqual([]);
  });

  it('renews its lease while a long migration runs, so nobody takes the lock over', async () => {
    const { url, name } = database();
    const dir = dirWith({ '20260101000000-slow.cjs': slow(2_000, 1) });
    const run = runMigrations({ url, migrationsDir: dir, leaseMs: 600 });
    await new Promise((r) => setTimeout(r, 1_400));
    const lock = await lockOf(name).findOne({});
    expect(lock).not.toBeNull();
    expect((lock!['expiresAt'] as Date).getTime()).toBeGreaterThan(Date.now());
    await run;
  });

  it('two starts at once: one applies, the other waits and finds nothing pending; both succeed', async () => {
    const { url, name } = database();
    const dir = dirWith({ '20260101000000-slow.cjs': slow(1_000, 1) });
    const results = await Promise.all([
      runMigrations({ url, migrationsDir: dir, pollMs: 100 }),
      runMigrations({ url, migrationsDir: dir, pollMs: 100 }),
    ]);
    expect(results.map((r) => r.length).sort()).toEqual([0, 1]);
    expect(await client.db(name).collection('slow').countDocuments()).toBe(1);
    expect(await lockOf(name).countDocuments()).toBe(0);
  });
});

describe('the analytics indexes migration', () => {
  const migration = createRequire(__filename)(path.join(MIGRATIONS_DIR, '20261203000000-analytics-indexes.cjs')) as {
    up: (db: unknown) => Promise<void>;
  };
  const refusing = (codeName: string) => ({
    collection: () => ({ createIndexes: () => Promise.resolve() }),
    createCollection: () => Promise.reject(Object.assign(new Error(codeName), { codeName })),
  });

  it('goes on when a collection exists, and fails when one cannot be created', async () => {
    await expect(migration.up(refusing('NamespaceExists'))).resolves.toBeUndefined();
    await expect(migration.up(refusing('Unauthorized'))).rejects.toThrow('Unauthorized');
  });
});
