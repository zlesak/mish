import { getEventListeners } from 'node:events';
import { MongoServerSelectionError, type Db } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { VirusScanUnavailableError } from '../../src/antivirus/clamd';
import { captureLogger, ciMs } from '../../src/testing';
import { testDatabase, type TestDatabase } from '../../src/testing/mongo';
import {
  backoffMs,
  JOBS_COLLECTION,
  JobQueue,
  LeaseLostError,
  QueueWorker,
  type JobContext,
  type JobDocument,
} from '../../src/queue/queue';

// Integration tests on a Testcontainers Mongo replica set (W7 Done: "a job fails 3× → the backoff grows, then it is in
// dead-letter; concurrency of model-processing ≤ the configured limit"). AS-02, R17, T-B3-05.
let t: TestDatabase;
let queue: JobQueue;
const workers: QueueWorker[] = [];

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  queue = new JobQueue(t.db);
  await queue.ensureIndexes();
});
afterAll(() => t.close());
beforeEach(async () => {
  await t.db.collection(JOBS_COLLECTION).deleteMany({});
  await t.db.collection('effects').deleteMany({});
});
afterEach(async () => {
  await Promise.all(workers.splice(0).map((w) => w.stop(100)));
});

function worker(options: ConstructorParameters<typeof QueueWorker>[3] = {}, log = captureLogger()): QueueWorker {
  const w = new QueueWorker(t.client, t.db, log.logger, { pollMs: 10, ...options });
  workers.push(w);
  return w;
}
const jobs = () => t.db.collection<JobDocument>(JOBS_COLLECTION);

/** The same database, but every lease renewal (an update that only sets leaseUntil) takes `ms` longer, like a slow link. */
function slowRenewals(db: Db, ms: number): Db {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop !== 'collection') return Reflect.get(target, prop, receiver) as unknown;
      return (name: string) => {
        const collection = target.collection(name);
        return new Proxy(collection, {
          get(c, p, r) {
            const value = Reflect.get(c, p, r) as unknown;
            if (p !== 'updateOne' || typeof value !== 'function') return value;
            return async (filter: unknown, update: { $set?: Record<string, unknown> }, ...rest: unknown[]) => {
              const set = update.$set ?? {};
              if (Object.keys(set).length === 1 && 'leaseUntil' in set) await sleep(ms);
              return (value as (...a: unknown[]) => unknown).call(c, filter, update, ...rest);
            };
          },
        });
      };
    },
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('JobQueue + QueueWorker (AS-02, R17)', () => {
  it('runs an enqueued job once and marks it succeeded', async () => {
    const w = worker();
    const seen: unknown[] = [];
    w.register('search-reindex', async (job) => void seen.push(job.payload));
    await queue.enqueue({ kind: 'search-reindex', payload: { all: true } });
    await w.drain();
    expect(seen).toEqual([{ all: true }]);
    expect((await jobs().findOne())?.state).toBe('succeeded');
  });

  it('an unanswered antivirus gets more attempts, closer together; other failures keep the job’s limits (#723)', async () => {
    const scanRetry = { maxAttempts: 5, backoffMaxMs: 50, windowMs: 60_000 };
    const options = { maxAttempts: 2, backoffBaseMs: 40, scanRetry };
    const w = worker();
    w.register('file-check', async () => Promise.reject(new VirusScanUnavailableError('down')), options);
    w.register('other', async () => Promise.reject(new Error('bug')), options);
    await queue.enqueue({ kind: 'file-check', payload: {} });
    await queue.enqueue({ kind: 'other', payload: {} });
    w.start();
    await vi.waitFor(async () => expect(await jobs().countDocuments({ state: 'dead' })).toBe(2), {
      timeout: ciMs(5_000),
    });
    expect((await jobs().findOne({ kind: 'other' }))?.attempts).toBe(2);
    const scanned = await jobs().findOne({ kind: 'file-check' });
    expect(scanned?.attempts).toBe(5);
    for (const failure of scanned!.failures.slice(0, -1))
      expect(failure.retryAt!.getTime() - failure.at.getTime()).toBeLessThanOrEqual(50);
  });

  const scanOptions = {
    maxAttempts: 2,
    backoffBaseMs: 1,
    scanRetry: { maxAttempts: 5, backoffMaxMs: 1, windowMs: 60_000 },
  };
  const drained = async (w: QueueWorker) => {
    await expect
      .poll(async () => (await w.drain(), (await jobs().findOne())?.state), { timeout: ciMs(5_000), interval: 5 })
      .toBe('dead');
    return (await jobs().findOne())!;
  };

  it('an outage of the antivirus does not raise the limit for later failures of other kinds (#723)', async () => {
    const log = captureLogger();
    const w = worker({}, log);
    let runs = 0;
    w.register(
      'file-check',
      async () => Promise.reject(++runs === 1 ? new VirusScanUnavailableError('down') : new Error('bug')),
      scanOptions,
    );
    await queue.enqueue({ kind: 'file-check', payload: {} });
    const job = await drained(w);
    expect(job).toMatchObject({ attempts: 3, scanFailures: 1 });
    expect(job.maxAttempts).toBeUndefined();
    // The alert line counts the failures its limit is of.
    expect(log.lines()).toContainEqual(
      expect.objectContaining({ 'event.action': 'dead-letter', 'mish.attempts': 2, 'mish.max_attempts': 2 }),
    );
  });

  it('a second outage of the antivirus has its own window once an attempt failed for another reason (#723)', async () => {
    const w = worker();
    const windowMs = 200;
    let runs = 0;
    w.register(
      'file-check',
      async () => {
        if (++runs === 1) throw new VirusScanUnavailableError('down');
        if (runs === 2) {
          await sleep(windowMs + 50);
          throw new Error('bug');
        }
        if (runs === 3) throw new VirusScanUnavailableError('down again');
      },
      { ...scanOptions, scanRetry: { ...scanOptions.scanRetry, windowMs } },
    );
    await queue.enqueue({ kind: 'file-check', payload: {} });
    await expect
      .poll(async () => (await w.drain(), (await jobs().findOne())?.state), { timeout: ciMs(5_000), interval: 5 })
      .toBe('succeeded');
    expect(await jobs().findOne()).toMatchObject({ attempts: 4, scanFailures: 2 });
  });

  it.each([
    ['runs its last own attempt', 2, 1],
    ['is dead-lettered without running', 3, 0],
  ])(
    'a job taken over after a lost lease, with one attempt that waited for the antivirus, %s (#723)',
    async (_, attempts, expected) => {
      const w = worker();
      let runs = 0;
      w.register('file-check', async () => Promise.reject(new Error(`run ${++runs}`)), scanOptions);
      const id = await queue.enqueue({ kind: 'file-check', payload: {} });
      await jobs().updateOne(
        { _id: id! },
        { $set: { state: 'running', attempts, scanFailures: 1, leaseOwner: 'dead-worker', leaseUntil: new Date(0) } },
      );
      expect((await drained(w)).attempts).toBe(attempts + 1);
      expect(runs).toBe(expected);
    },
  );

  it('gives up on an antivirus that has not answered for the whole window, with attempts left (#723)', async () => {
    const w = worker();
    w.register('file-check', async () => Promise.reject(new VirusScanUnavailableError('down')), scanOptions);
    const id = await queue.enqueue({ kind: 'file-check', payload: {} });
    await jobs().updateOne(
      { _id: id! },
      { $set: { attempts: 1, scanFailures: 1, scanFailedAt: new Date(Date.now() - 60_000) } },
    );
    await w.drain();
    expect(await jobs().findOne()).toMatchObject({ state: 'dead', attempts: 2 });
  });

  it('a job enqueued in a rolled-back transaction never runs', async () => {
    const session = t.client.startSession();
    await expect(
      session.withTransaction(async () => {
        await queue.enqueue({ kind: 'search-reindex', payload: {} }, { session });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    await session.endSession();
    expect(await jobs().countDocuments()).toBe(0);
  });

  it('fails 3× with a growing backoff, then lands in dead-letter with an alert line and onDead', async () => {
    const log = captureLogger();
    const w = worker({}, log);
    const runs: number[] = [];
    const dead: string[] = [];
    w.register(
      'model-processing',
      async () => {
        runs.push(Date.now());
        throw new Error('clamd unreachable');
      },
      { maxAttempts: 3, backoffBaseMs: 60, onDead: async (job) => void dead.push(job._id) },
    );
    const id = await queue.enqueue({ kind: 'model-processing', payload: {} });
    for (let i = 0; i < 3; i++) {
      await expect.poll(async () => (await w.tick(), runs.length), { timeout: 3_000, interval: 5 }).toBe(i + 1);
      await w.idle();
    }
    const doc = await jobs().findOne({ _id: id! });
    expect(doc?.state).toBe('dead');
    expect(doc?.attempts).toBe(3);
    // Backoff: the planned delays double (60 ms, 120 ms), and no attempt starts before its delay is over. The real gaps
    // aren't compared with each other: on a busy machine the first one can take longer than the second.
    const planned = doc!.failures.slice(0, 2).map((f) => f.retryAt!.getTime() - f.at.getTime());
    expect(planned).toEqual([60, 120]);
    expect(runs[1]! - runs[0]!).toBeGreaterThanOrEqual(60);
    expect(runs[2]! - runs[1]!).toBeGreaterThanOrEqual(120);
    expect(doc?.failures.at(-1)).toMatchObject({ attempt: 3, error: 'Error: clamd unreachable' });
    expect(doc?.failures.at(-1)?.retryAt).toBeUndefined();
    expect(dead).toEqual([id]);
    expect(log.lines()).toContainEqual(
      expect.objectContaining({
        'log.level': 'error',
        'event.dataset': 'mish.queue',
        'event.action': 'dead-letter',
        'mish.job.kind': 'model-processing',
      }),
    );
    // Dead stays dead: nothing more runs.
    await sleep(150);
    await w.drain();
    expect(runs).toHaveLength(3);
  });

  it('backoff is exponential and capped', () => {
    expect([1, 2, 3, 4, 5].map((n) => backoffMs(n, 1_000, 10_000))).toEqual([1_000, 2_000, 4_000, 8_000, 10_000]);
  });

  it('a job that succeeds on the second attempt runs exactly twice', async () => {
    const w = worker();
    let n = 0;
    w.register(
      'search-reindex',
      async () => {
        if (++n === 1) throw new Error('transient');
      },
      { backoffBaseMs: 1 },
    );
    await queue.enqueue({ kind: 'search-reindex', payload: {} });
    await w.drain();
    await sleep(5);
    await w.drain();
    expect(n).toBe(2);
    expect((await jobs().findOne())?.state).toBe('succeeded');
  });

  it('never runs more than the concurrency limit of model-processing at once (and does use it)', async () => {
    const w = worker({ maxConcurrency: 10 });
    let now = 0;
    let peak = 0;
    w.register(
      'model-processing',
      async () => {
        peak = Math.max(peak, ++now);
        await sleep(40);
        now--;
      },
      { concurrency: 2 },
    );
    // Another kind with free slots must not borrow model-processing's.
    let other = 0;
    w.register('search-reindex', async () => void other++, { concurrency: 4 });
    for (let i = 0; i < 8; i++) await queue.enqueue({ kind: 'model-processing', payload: { i } });
    for (let i = 0; i < 3; i++) await queue.enqueue({ kind: 'search-reindex', payload: { i } });
    w.start(queue);
    await expect.poll(() => jobs().countDocuments({ state: 'succeeded' }), { timeout: 10_000 }).toBe(11);
    expect(peak).toBe(2);
    expect(other).toBe(3);
  });

  it('two workers (two processes) together still respect the per-process limit, and no job runs twice', async () => {
    const counts = new Map<number, number>();
    for (const owner of ['a', 'b']) {
      const w = worker({ owner });
      w.register(
        'model-processing',
        async (job) => {
          const i = (job.payload as { i: number }).i;
          counts.set(i, (counts.get(i) ?? 0) + 1);
          await sleep(10);
        },
        { concurrency: 1 },
      );
      w.start(queue);
    }
    for (let i = 0; i < 10; i++) await queue.enqueue({ kind: 'model-processing', payload: { i } });
    await expect.poll(() => jobs().countDocuments({ state: 'succeeded' }), { timeout: 10_000 }).toBe(10);
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
    expect(counts.size).toBe(10);
  });

  it('the global limit (separate pool size) caps all kinds together', async () => {
    const w = worker({ maxConcurrency: 1 });
    let now = 0;
    let peak = 0;
    const handler = async () => {
      peak = Math.max(peak, ++now);
      await sleep(20);
      now--;
    };
    w.register('model-processing', handler, { concurrency: 3 });
    w.register('search-reindex', handler, { concurrency: 3 });
    for (let i = 0; i < 3; i++) {
      await queue.enqueue({ kind: 'model-processing', payload: {} });
      await queue.enqueue({ kind: 'search-reindex', payload: {} });
    }
    w.start(queue);
    await expect.poll(() => jobs().countDocuments({ state: 'succeeded' }), { timeout: 10_000 }).toBe(6);
    expect(peak).toBe(1);
  });

  it('returnSettles: a handler that returns after the timeout succeeds its job, one that throws does not', async () => {
    const w = worker();
    const late = async (job: JobContext) => {
      await new Promise<void>((r) => job.signal.addEventListener('abort', () => r(), { once: true }));
      if (job.kind === 'search-reindex') throw new Error('gave up');
    };
    const options = { timeoutMs: 50, maxAttempts: 1, returnSettles: true };
    w.register('model-processing', late, options);
    w.register('search-reindex', late, options);
    await queue.enqueue({ kind: 'model-processing', payload: {} });
    await queue.enqueue({ kind: 'search-reindex', payload: {} });
    await w.drain();
    expect((await jobs().findOne({ kind: 'model-processing' }))?.state).toBe('succeeded');
    expect((await jobs().findOne({ kind: 'search-reindex' }))?.state).toBe('dead');
  });

  it('an attempt over its timeout is aborted and, once its handler stops, counts as a failure', async () => {
    const w = worker();
    let aborted = false;
    w.register(
      'model-processing',
      (job) =>
        new Promise<void>((_, reject) =>
          job.signal.addEventListener('abort', () => ((aborted = true), reject(job.signal.reason)), { once: true }),
        ),
      { timeoutMs: 50, maxAttempts: 1 },
    );
    await queue.enqueue({ kind: 'model-processing', payload: {} });
    await w.drain();
    expect(aborted).toBe(true);
    const doc = await jobs().findOne();
    expect(doc?.state).toBe('dead');
    expect(doc?.failures[0]?.error).toMatch(/JobTimeoutError/);
  });

  it('a crashed worker’s job is taken over after its lease and finished by another worker', async () => {
    const id = await queue.enqueue({ kind: 'search-reindex', payload: {} });
    // State after a crash: running, lease of the dead worker expired.
    await jobs().updateOne(
      { _id: id! },
      { $set: { state: 'running', attempts: 1, leaseOwner: 'dead', leaseUntil: new Date(Date.now() - 1) } },
    );
    const w = worker();
    let n = 0;
    w.register('search-reindex', async () => void n++);
    await w.drain();
    expect(n).toBe(1);
    expect(await jobs().findOne({ _id: id! })).toMatchObject({ state: 'succeeded', attempts: 2 });
  });

  it('a live lease is respected: the job is not run twice in parallel', async () => {
    const id = await queue.enqueue({ kind: 'search-reindex', payload: {} });
    await jobs().updateOne(
      { _id: id! },
      { $set: { state: 'running', leaseOwner: 'other', leaseUntil: new Date(Date.now() + 60_000) } },
    );
    const w = worker();
    let n = 0;
    w.register('search-reindex', async () => void n++);
    await w.drain();
    expect(n).toBe(0);
  });

  it('a job that keeps killing its worker is dead-lettered once its attempts are used up by lost leases', async () => {
    const id = await queue.enqueue({ kind: 'model-processing', payload: {} });
    await jobs().updateOne(
      { _id: id! },
      { $set: { state: 'running', attempts: 3, leaseOwner: 'dead', leaseUntil: new Date(Date.now() - 1) } },
    );
    const w = worker();
    let n = 0;
    w.register('model-processing', async () => void n++, { maxAttempts: 3 });
    await w.drain();
    expect(n).toBe(0);
    expect((await jobs().findOne({ _id: id! }))?.state).toBe('dead');
  });

  // The clock of the claim, the lease and its renewal is the test's: on a busy machine a renewal that is late in real
  // time cannot let the lease end (#873).
  it('long jobs renew their lease, so nobody takes them over while they run', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: Date.now() });
    try {
      const leaseMs = 60;
      const a = worker({ owner: 'a', leaseMs });
      const b = worker({ owner: 'b', leaseMs });
      let n = 0;
      let release = () => undefined as void;
      const handler = () => {
        n++;
        return new Promise<void>((r) => (release = r));
      };
      a.register('model-processing', handler);
      b.register('model-processing', handler);
      const id = await queue.enqueue({ kind: 'model-processing', payload: {} });
      await a.tick();
      // Far past the first lease, a renewal interval at a time, each seen as written before the other worker looks.
      for (let i = 0; i < 12; i++) {
        vi.advanceTimersByTime(leaseMs / 3);
        const renewed = Date.now() + leaseMs;
        const leased = async () => (await jobs().findOne({ _id: id! }))!.leaseUntil!.getTime();
        // Waited for in real time: vi.waitFor and expect.poll would move the test's clock while they wait.
        for (let tries = 0; tries < 300 && (await leased()) < renewed; tries++) await sleep(5);
        expect(await leased()).toBe(renewed);
        expect(await b.tick()).toBe(0);
      }
      release();
      await a.idle();
      expect(n).toBe(1);
      expect((await jobs().findOne({ _id: id! }))?.state).toBe('succeeded');
    } finally {
      vi.useRealTimers();
    }
  });

  it('on shutdown a running job is aborted after the grace period and goes back to the queue without losing an attempt', async () => {
    const w = new QueueWorker(t.client, t.db, captureLogger().logger, { pollMs: 10 });
    w.register(
      'model-processing',
      (job) =>
        new Promise<void>((_, reject) =>
          job.signal.addEventListener('abort', () => reject(job.signal.reason), { once: true }),
        ),
    );
    const id = await queue.enqueue({ kind: 'model-processing', payload: {} });
    await w.tick();
    await w.stop(20);
    expect(await jobs().findOne({ _id: id! })).toMatchObject({ state: 'queued', attempts: 0, leaseOwner: null });
  });

  it('recurring jobs: at most one waits at a time (dedupeKey)', async () => {
    expect(
      await queue.enqueue({ kind: 'kit.cleanup', payload: {}, dedupeKey: 'recurring:kit.cleanup' }),
    ).not.toBeNull();
    expect(await queue.enqueue({ kind: 'kit.cleanup', payload: {}, dedupeKey: 'recurring:kit.cleanup' })).toBeNull();
    const w = worker();
    w.register('kit.cleanup', async () => undefined);
    await w.drain();
    // Finished: the key is free again.
    expect(
      await queue.enqueue({ kind: 'kit.cleanup', payload: {}, dedupeKey: 'recurring:kit.cleanup' }),
    ).not.toBeNull();
  });

  it('runs the handler with the worker’s own client (separate pool) and the job’s correlation id', async () => {
    const own = await testDatabase(inject('mongoUrl'), { maxPoolSize: 2 });
    try {
      const w = new QueueWorker(own.client, own.db, captureLogger().logger);
      workers.push(w);
      const q = new JobQueue(own.db);
      let seenClient: unknown;
      w.register('search-reindex', async (job) => void (seenClient = job.client));
      await q.enqueue({ kind: 'search-reindex', payload: {} });
      await w.drain();
      expect(seenClient).toBe(own.client);
      expect(seenClient).not.toBe(t.client);
    } finally {
      await own.close();
    }
  });

  it('refuses a concurrency below 1 and a kind registered twice', () => {
    const w = worker();
    expect(() => w.register('x', async () => undefined, { concurrency: 0 })).toThrow(/concurrency/);
    w.register('y', async () => undefined);
    expect(() => w.register('y', async () => undefined)).toThrow(/twice/);
  });

  it('P-Q1: a handler that ignores its signal past the timeout keeps its slot: never two attempts at once (DEVCR M2)', async () => {
    const w = worker();
    let running = 0;
    let peak = 0;
    let runs = 0;
    w.register(
      'model-processing',
      async () => {
        runs++;
        peak = Math.max(peak, ++running);
        await sleep(400); // work that does not look at the signal
        running--;
      },
      { concurrency: 1, timeoutMs: 100, maxAttempts: 3, backoffBaseMs: 10 },
    );
    const id = await queue.enqueue({ kind: 'model-processing', payload: {} });
    w.start(queue);
    await sleep(350);
    // Still the first attempt: not requeued while its handler runs, and leased the whole time.
    expect(await jobs().findOne({ _id: id! })).toMatchObject({ state: 'running', attempts: 1 });
    await expect.poll(() => runs, { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
    await w.stop(10);
    expect(peak).toBe(1);
    // The timed-out attempt counted as a failure once the handler had settled.
    expect((await jobs().findOne({ _id: id! }))?.failures[0]?.error).toMatch(/JobTimeoutError/);
  });

  it('P-Q2: a failing last attempt whose lease another worker took over: no dead-letter, no alert, no onDead (DEVCR m1)', async () => {
    const log = captureLogger();
    const w = worker({ owner: 'A' }, log);
    let onDead = 0;
    const id = await queue.enqueue({ kind: 'k', payload: {}, maxAttempts: 1 });
    w.register(
      'k',
      async () => {
        await jobs().updateOne({ _id: id! }, { $set: { leaseOwner: 'B' } }); // B took over (A looked dead)
        throw new Error('boom');
      },
      { onDead: async () => void onDead++ },
    );
    await w.drain();
    expect(await jobs().findOne({ _id: id! })).toMatchObject({ state: 'running', leaseOwner: 'B' });
    expect(onDead).toBe(0);
    expect(log.lines().filter((l) => l['event.action'] === 'dead-letter')).toEqual([]);
  });

  it('a failing attempt whose lease was taken over does not requeue the job either (DEVCR m1)', async () => {
    const log = captureLogger();
    const w = worker({ owner: 'A' }, log);
    const id = await queue.enqueue({ kind: 'k', payload: {} });
    w.register('k', async () => {
      await jobs().updateOne({ _id: id! }, { $set: { leaseOwner: 'B' } });
      throw new Error('boom');
    });
    await w.drain();
    expect(await jobs().findOne({ _id: id! })).toMatchObject({ state: 'running', leaseOwner: 'B', failures: [] });
    // Nor does it report a retry that it did not schedule.
    expect(log.lines().filter((l) => l['message'] === 'job failed; will retry')).toEqual([]);
  });

  it('fencing: a stale handler cannot commit its writes after another worker took the job over', async () => {
    const w = worker({ owner: 'A' });
    const id = await queue.enqueue({ kind: 'k', payload: {} });
    let fenced: unknown;
    w.register('k', async (job) => {
      await jobs().updateOne({ _id: id! }, { $set: { leaseOwner: 'B' } }); // taken over mid-run
      const session = job.client.startSession();
      try {
        await session.withTransaction(async () => {
          await job.db.collection('effects').insertOne({ _id: 'stale' as never }, { session });
          await job.fence(session);
        });
      } catch (e) {
        fenced = e;
      } finally {
        await session.endSession();
      }
    });
    await w.drain();
    expect(fenced).toBeInstanceOf(LeaseLostError);
    expect(await t.db.collection('effects').countDocuments()).toBe(0);
  });

  it('fencing passes for the lease holder: its writes commit', async () => {
    const w = worker();
    w.register('k', async (job) => {
      const session = job.client.startSession();
      try {
        await session.withTransaction(async () => {
          await job.db.collection('effects').insertOne({ _id: 'mine' as never }, { session });
          await job.fence(session);
        });
      } finally {
        await session.endSession();
      }
    });
    await queue.enqueue({ kind: 'k', payload: {} });
    await w.drain();
    expect(await t.db.collection('effects').countDocuments()).toBe(1);
    expect((await jobs().findOne())?.state).toBe('succeeded');
  });

  it('N1: a handler that never settles raises a job-stuck alert, keeps its slot, and stop() still returns after its grace (DEVCR n1)', async () => {
    const log = captureLogger();
    // Lease renewals take 120 ms (a slow runner or VM, DEVCR r3-1): one is usually in flight when stop() is called.
    const w = new QueueWorker(t.client, slowRenewals(t.db, 120), log.logger, {
      pollMs: 10,
      leaseMs: 300,
      abortWaitMs: 400,
    });
    w.register('model-processing', () => new Promise<void>(() => undefined), {
      concurrency: 1,
      timeoutMs: 50,
      stuckGraceMs: 100,
    });
    const id = await queue.enqueue({ kind: 'model-processing', payload: { n: 1 } });
    await w.tick();
    // The kind's only slot stays taken (releasing it would run two attempts at once, M2): a second job waits.
    await queue.enqueue({ kind: 'model-processing', payload: { n: 2 } });
    await expect
      .poll(() => log.lines().filter((l) => l['event.action'] === 'job-stuck'), { timeout: 3_000 })
      .toEqual([expect.objectContaining({ 'log.level': 'error', 'event.dataset': 'mish.queue', 'mish.job.id': id })]);
    expect(await w.tick()).toBe(0);
    const t0 = Date.now();
    await w.stop(50);
    expect(Date.now() - t0).toBeLessThan(ciMs(1_500)); // #497: scaled for a loaded runner
    // Left leased to this (dying) instance: not requeued, and no longer renewed from the moment stop() resolves (an
    // in-flight renewal was awaited), so another instance takes it over when the lease runs out.
    const after = await jobs().findOne({ _id: id! });
    expect(after).toMatchObject({ state: 'running', attempts: 1 });
    await sleep(350);
    expect((await jobs().findOne({ _id: id! }))?.leaseUntil?.getTime()).toBe(after?.leaseUntil?.getTime());
    expect(after!.leaseUntil!.getTime()).toBeLessThan(Date.now());
  });

  it('n2: a stale attempt of the same worker is fenced by its attempt number (owner and state match again)', async () => {
    const w = worker({ owner: 'A', leaseMs: 60_000 });
    const release = { stale: () => undefined as void, fresh: () => undefined as void };
    let fenced: unknown;
    w.register(
      'k',
      async (job) => {
        if (job.attempt === 1) {
          await new Promise<void>((r) => (release.stale = r));
          const session = job.client.startSession();
          try {
            await session.withTransaction(async () => {
              await job.db.collection('effects').insertOne({ _id: 'stale' as never }, { session });
              await job.fence(session);
            });
          } catch (e) {
            fenced = e;
          } finally {
            await session.endSession();
          }
          return;
        }
        await new Promise<void>((r) => (release.fresh = r));
      },
      { concurrency: 2 },
    );
    const id = await queue.enqueue({ kind: 'k', payload: {} });
    await w.tick(); // A runs attempt 1 and pauses
    // Meanwhile: B took the job over (attempt 2), failed it, and it was requeued; A claims it again as attempt 3.
    await jobs().updateOne(
      { _id: id! },
      { $set: { state: 'queued', attempts: 2, leaseOwner: null, runAt: new Date() } },
    );
    await w.tick();
    expect(await jobs().findOne({ _id: id! })).toMatchObject({ state: 'running', leaseOwner: 'A', attempts: 3 });
    release.stale();
    await expect.poll(() => fenced, { timeout: 3_000 }).toBeInstanceOf(LeaseLostError);
    expect(await t.db.collection('effects').countDocuments()).toBe(0);
    // The stale attempt does not decide the job either: attempt 3 still runs, then succeeds.
    expect(await jobs().findOne({ _id: id! })).toMatchObject({ state: 'running', attempts: 3 });
    release.fresh();
    await w.idle();
    expect((await jobs().findOne({ _id: id! }))?.state).toBe('succeeded');
  });
});

describe('QueueWorker idle wait (#521)', () => {
  const abortListeners = (w: QueueWorker) => getEventListeners(w['shutdown'].signal, 'abort').length;
  const waiting = (w: QueueWorker) => expect.poll(() => abortListeners(w), { interval: 5 }).toBe(1);

  it('many idle waits keep no abort listener behind', async () => {
    const w = worker({ pollMs: 2 });
    w.register('search-reindex', async () => undefined);
    const atPoll: number[] = [];
    const tick = w.tick.bind(w);
    vi.spyOn(w, 'tick').mockImplementation(() => {
      atPoll.push(abortListeners(w));
      return tick();
    });
    w.start(queue);
    await expect.poll(() => atPoll.length, { timeout: ciMs(10_000) }).toBeGreaterThan(30);
    expect(new Set(atPoll)).toEqual(new Set([0]));
  });

  it('an enqueue ends the wait early, and the woken wait keeps no listener behind', async () => {
    const w = worker({ pollMs: 600_000 });
    let runs = 0;
    w.register('search-reindex', async () => void runs++);
    w.start(queue);
    for (let i = 1; i <= 5; i++) {
      await waiting(w);
      await queue.enqueue({ kind: 'search-reindex', payload: {} });
      await expect.poll(() => runs, { timeout: ciMs(5_000) }).toBe(i);
      // The finished job wakes the loop too: an enqueue during that poll would wait for the next one.
      await w.idle();
    }
    await waiting(w);
  });

  it('stop() ends a wait at once and leaves no listener', async () => {
    const w = worker({ pollMs: 600_000 });
    w.start(queue);
    await waiting(w);
    await w.stop();
    expect(abortListeners(w)).toBe(0);
  });

  it('a stop() that lands during a poll does not start a wait', async () => {
    // Short enough that a wait started by mistake still ends inside the teardown's limit.
    const w = worker({ pollMs: 30_000 });
    let stopped: Promise<void> | undefined;
    vi.spyOn(w, 'tick').mockImplementationOnce(async () => {
      // start() runs the first poll before it has stored the loop that stop() waits for.
      await Promise.resolve();
      stopped = w.stop();
      return 0;
    });
    w.start(queue);
    await expect.poll(() => stopped !== undefined).toBe(true);
    await stopped;
    expect(abortListeners(w)).toBe(0);
  });
});

/** The same database, but while `down` every update of a document fails, as in a Mongo outage. Claims still work. */
function outage(db: Db): { db: Db; down: boolean; refused: number } {
  const state = { db, down: true, refused: 0 };
  state.db = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop !== 'collection') return Reflect.get(target, prop, receiver) as unknown;
      return (name: string) =>
        new Proxy(target.collection(name), {
          get(c, p, r) {
            const value = Reflect.get(c, p, r) as unknown;
            if (p !== 'updateOne' || typeof value !== 'function') return value;
            return (...args: unknown[]) => {
              if (!state.down) return (value as (...a: unknown[]) => unknown).apply(c, args);
              state.refused++;
              return Promise.reject(new MongoServerSelectionError('connect ECONNREFUSED', {} as never));
            };
          },
        });
    },
  });
  return state;
}

describe('QueueWorker when the outcome of a job cannot be written (#557)', () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => void unhandled.push(reason);
  beforeEach(() => {
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
  });
  afterEach(() => void process.off('unhandledRejection', onUnhandled));

  // Long enough that "not before the lease ends" can be asserted on a loaded runner.
  const leaseMs = ciMs(600);
  const unrecorded = (log: ReturnType<typeof captureLogger>) =>
    log.lines().filter((l) => l['event.action'] === 'job-outcome-unrecorded');
  const fail = () => Promise.reject(new Error('boom'));
  const succeed = () => Promise.resolve();

  it.each([
    { outcome: 'success', first: succeed, maxAttempts: 3, state: 'succeeded', runs: 2, onDeadCalls: 0 },
    { outcome: 'requeue after a failure', first: fail, maxAttempts: 3, state: 'succeeded', runs: 2, onDeadCalls: 0 },
    // The last attempt is used up: the next claim dead-letters the job without running it again.
    { outcome: 'dead-letter', first: fail, maxAttempts: 1, state: 'dead', runs: 1, onDeadCalls: 1 },
    { outcome: 'success on the last attempt', first: succeed, maxAttempts: 1, state: 'dead', runs: 1, onDeadCalls: 1 },
  ])('$outcome: warns, frees the slot and leaves the job to its lease', async (c) => {
    const log = captureLogger();
    const mongo = outage(t.db);
    const w = new QueueWorker(t.client, mongo.db, log.logger, { pollMs: 10, leaseMs, maxConcurrency: 1 });
    workers.push(w);
    let runs = 0;
    let dead = 0;
    let others = 0;
    const id = await queue.enqueue({
      kind: 'k',
      payload: { secret: 'do-not-log' },
      maxAttempts: c.maxAttempts,
      dedupeKey: 'one',
    });
    w.register('k', () => (++runs === 1 ? c.first() : succeed()), { onDead: async () => void dead++ });
    w.register('other', async () => void others++);

    expect(await w.tick()).toBe(1);
    await w.idle();
    expect(unrecorded(log)).toEqual([
      expect.objectContaining({
        'log.level': 'warn',
        'event.dataset': 'mish.queue',
        'mish.job.id': id,
        'mish.job.kind': 'k',
        err: {
          type: 'MongoServerSelectionError',
          message: 'connect ECONNREFUSED',
          stack_trace: expect.stringContaining('queue.test.ts') as unknown,
        },
      }),
    ]);
    expect(log.raw()).not.toContain('do-not-log');
    expect(await jobs().findOne({ _id: id! })).toMatchObject({ state: 'running', attempts: 1, leaseOwner: w.owner });

    // Mongo is back. The only slot is free, and the lease still protects the job.
    mongo.down = false;
    await queue.enqueue({ kind: 'other', payload: {} });
    await w.drain();
    expect(others).toBe(1);
    expect(runs).toBe(1);

    w.start(queue);
    await expect.poll(async () => (await jobs().findOne({ _id: id! }))?.state, { timeout: ciMs(5_000) }).toBe(c.state);
    await w.idle();
    expect(runs).toBe(c.runs);
    expect(dead).toBe(c.onDeadCalls);
    const doc = await jobs().findOne({ _id: id! });
    expect(doc).toMatchObject({ attempts: 2, leaseOwner: null, leaseUntil: null });
    expect(doc).not.toHaveProperty('dedupeKey');
    expect(unhandled).toEqual([]);
  });

  it.each(['idle', 'drain', 'stop'] as const)('%s() waits for the running job and resolves', async (method) => {
    const log = captureLogger();
    const mongo = outage(t.db);
    const w = new QueueWorker(t.client, mongo.db, log.logger, { pollMs: 10 });
    workers.push(w);
    let release = () => undefined as void;
    let done = false;
    w.register('k', () => new Promise<void>((r) => (release = r)));
    await queue.enqueue({ kind: 'k', payload: {} });
    await w.tick();
    const waiting = w[method]().then(() => (done = true));
    await sleep(30);
    expect(done).toBe(false);
    release();
    await waiting;
    expect(unrecorded(log)).toHaveLength(1);
    expect(unhandled).toEqual([]);
  });

  it('stop() resolves when the write that hands an aborted job back fails, and so do failing lease renewals', async () => {
    const log = captureLogger();
    const mongo = outage(t.db);
    const w = new QueueWorker(t.client, mongo.db, log.logger, { pollMs: 10, leaseMs: 30 });
    workers.push(w);
    w.register(
      'k',
      (job) =>
        new Promise<void>((_, reject) =>
          job.signal.addEventListener('abort', () => reject(job.signal.reason), { once: true }),
        ),
    );
    await queue.enqueue({ kind: 'k', payload: {} });
    await w.tick();
    await expect.poll(() => mongo.refused).toBeGreaterThan(1); // renewals
    await w.stop(10);
    expect(unrecorded(log)).toHaveLength(1);
    expect(unhandled).toEqual([]);
  });
});
