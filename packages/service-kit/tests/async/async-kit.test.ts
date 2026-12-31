import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { Injectable, Module, type INestApplication, type OnModuleInit } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { parseMatrix } from '../../src/authz/matrix';
import { DomainEventPublisher } from '../../src/events/events';
import { ServiceKitModule } from '../../src/nest/service-kit.module';
import { KIT_MONGO } from '../../src/nest/tokens';
import { CONSUMED_COLLECTION, DEAD_TTL_INDEX, OutboxRelay } from '../../src/outbox/relay';
import { IDEMPOTENCY_COLLECTION } from '../../src/idempotency/idempotency';
import { JOBS_COLLECTION, JobQueue, QueueWorker } from '../../src/queue/queue';
import { captureLogger, createTestIssuer, testConfig } from '../../src/testing';
import { testDatabase, type TestDatabase } from '../../src/testing/mongo';
import { KIT_WORKER_MONGO } from '../../src/async/async-kit';
import { CLEANUP_JOB, CleanupRegistry } from '../../src/async/cleanup';

// The kit's background work inside Nest (AS-02, AS-03, AS-06): a module registers a consumer, a job kind and a cleanup
// task in onModuleInit; after bootstrap the relay, the worker and the recurring cleanup run, and close() stops them.
const matrix = parseMatrix(fs.readFileSync(path.join(__dirname, '../authz/__fixtures__/sample-matrix.yaml'), 'utf8'));

@Injectable()
class SampleAsync implements OnModuleInit {
  events: string[] = [];
  jobs: unknown[] = [];
  orphansRemoved = 0;

  constructor(
    private readonly relay: OutboxRelay,
    private readonly worker: QueueWorker,
    private readonly cleanup: CleanupRegistry,
  ) {}

  onModuleInit(): void {
    this.relay.register({
      name: 'sample.on-model-processed',
      types: ['ModelProcessed'],
      handle: async (e) => void this.events.push(e.aggregate.id),
    });
    this.worker.register('search-reindex', async (job) => void this.jobs.push(job.payload));
    this.cleanup.register({
      name: 'sample.orphans',
      run: async ({ db }) => {
        const r = await db.collection('sample_files').deleteMany({ orphan: true });
        this.orphansRemoved += r.deletedCount;
        return r.deletedCount;
      },
    });
  }
}

@Module({ providers: [SampleAsync] })
class SampleAsyncModule {}

let t: TestDatabase;
let app: INestApplication;
const log = captureLogger();

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await t.db.collection('sample_files').insertMany([{ orphan: true }, { orphan: true }, { orphan: false }]);
  const issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({
          MONGO_URL: t.url,
          QUEUE_POLL_MS: '20',
          OUTBOX_POLL_MS: '20',
          QUEUE_POOL_SIZE: '3',
          OUTBOX_DEAD_RETENTION_DAYS: '30',
        }),
        matrix,
        logger: log.logger,
        keys: issuer.keys,
      }),
      SampleAsyncModule,
    ],
  }).compile();
  app = ref.createNestApplication({ logger: false });
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});

describe('async kit in Nest', () => {
  it('runs the recurring cleanup at startup: registered tasks remove orphans (AS-06)', async () => {
    const sample = app.get(SampleAsync);
    await expect.poll(() => sample.orphansRemoved, { timeout: 10_000 }).toBe(2);
    expect(await t.db.collection('sample_files').countDocuments()).toBe(1);
    await expect
      .poll(
        () =>
          t.db
            .collection(JOBS_COLLECTION)
            .findOne({ kind: CLEANUP_JOB })
            .then((j) => j?.state),
        {
          timeout: 5_000,
        },
      )
      .toBe('succeeded');
    expect(app.get(CleanupRegistry).names).toEqual(['sample.orphans']);
  });

  it('delivers an event published with the data to the module’s consumer, and runs an enqueued job', async () => {
    const mongo = app.get<MongoClient>(KIT_MONGO);
    const session = mongo.startSession();
    await session.withTransaction(async () => {
      await mongo
        .db()
        .collection('sample_models')
        .insertOne({ _id: 'm1' as never }, { session });
      await app.get(DomainEventPublisher).publish(session, {
        type: 'ModelProcessed',
        version: 1,
        aggregate: { type: 'model', id: 'm1' },
        data: {},
      });
      await app.get(JobQueue).enqueue({ kind: 'search-reindex', payload: { model: 'm1' } }, { session });
    });
    await session.endSession();
    const sample = app.get(SampleAsync);
    await expect.poll(() => sample.events, { timeout: 5_000 }).toEqual(['m1']);
    await expect.poll(() => sample.jobs, { timeout: 5_000 }).toEqual([{ model: 'm1' }]);
  });

  it('the worker uses its own Mongo client with QUEUE_POOL_SIZE connections (bulkhead), not the request pool', () => {
    const worker = app.get<MongoClient>(KIT_WORKER_MONGO);
    expect(worker).not.toBe(app.get<MongoClient>(KIT_MONGO));
    expect(worker.options.maxPoolSize).toBe(3);
  });

  it('creates the TTL and lookup indexes of outbox, queue and idempotency records', async () => {
    await expect
      .poll(
        async () =>
          (
            await t.db
              .collection('kit_idempotency')
              .indexes()
              .catch(() => [])
          ).length,
        { timeout: 5_000 },
      )
      .toBeGreaterThan(1);
    const outbox = await t.db.collection('kit_outbox').indexes();
    expect(outbox).toContainEqual(expect.objectContaining({ key: { publishedAt: 1 }, expireAfterSeconds: 604_800 }));
    // Dead entries expire after OUTBOX_DEAD_RETENTION_DAYS (#317).
    expect(outbox).toContainEqual(
      expect.objectContaining({
        key: { deadAt: 1 },
        expireAfterSeconds: 30 * 24 * 3600,
        partialFilterExpression: { status: 'dead' },
      }),
    );
    const jobs = await t.db.collection(JOBS_COLLECTION).indexes();
    expect(jobs).toContainEqual(expect.objectContaining({ key: { dedupeKey: 1 }, unique: true }));
  });
});

describe('WORKERS_ENABLED=false', () => {
  it('starts no relay, worker or cleanup (tooling, tests)', async () => {
    const other = await testDatabase(inject('mongoUrl'));
    try {
      const ref = await Test.createTestingModule({
        imports: [
          ServiceKitModule.forRoot({
            config: testConfig({ MONGO_URL: other.url, WORKERS_ENABLED: 'false', QUEUE_POLL_MS: '20' }),
            matrix,
            logger: captureLogger().logger,
            keys: (await createTestIssuer()).keys,
          }),
        ],
      }).compile();
      const a = ref.createNestApplication({ logger: false });
      await a.init();
      await new JobQueue(other.db).enqueue({ kind: CLEANUP_JOB, payload: {} });
      await new Promise((r) => setTimeout(r, 200));
      expect((await other.db.collection(JOBS_COLLECTION).findOne({ kind: CLEANUP_JOB }))?.state).toBe('queued');
      await a.close();
    } finally {
      await other.close();
    }
  });
});

describe('dead TTL index failure (#317)', () => {
  it('a dead TTL index that cannot be created leaves a warning; the consumed, queue and idempotency indexes still exist', async () => {
    const other = await testDatabase(inject('mongoUrl'));
    const warnLog = captureLogger();
    try {
      // Same name, another key: the dead TTL step fails (IndexKeySpecsConflict) on every start.
      await other.db.collection('kit_outbox').createIndex({ createdAt: 1 }, { name: DEAD_TTL_INDEX }, undefined);
      const ref = await Test.createTestingModule({
        imports: [
          ServiceKitModule.forRoot({
            config: testConfig({ MONGO_URL: other.url, WORKERS_ENABLED: 'false' }),
            matrix,
            logger: warnLog.logger,
            keys: (await createTestIssuer()).keys,
          }),
        ],
      }).compile();
      const a = ref.createNestApplication({ logger: false });
      await a.init();
      const keys = async (c: string) =>
        (
          await other.db
            .collection(c)
            .indexes()
            .catch(() => [])
        ).map((i) => i.key);
      await expect.poll(() => keys(IDEMPOTENCY_COLLECTION), { timeout: 5_000 }).toContainEqual({ createdAt: 1 });
      expect(await keys(CONSUMED_COLLECTION)).toContainEqual({ at: 1 });
      expect(await keys(JOBS_COLLECTION)).toContainEqual({ dedupeKey: 1 });
      expect(warnLog.lines()).toContainEqual(
        expect.objectContaining({ 'log.level': 'warn', 'event.action': 'dead-ttl-index-failed' }),
      );
      // Not the startup retry loop: the failure is reported once, the other indexes went through.
      expect(warnLog.lines().filter((l) => l['event.dataset'] === 'mish.queue')).toEqual([]);
      await a.close();
    } finally {
      await other.close();
    }
  });
});
