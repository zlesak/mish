import { randomUUID } from 'node:crypto';
import type { ClientSession, Db, MongoClient } from 'mongodb';
import { VirusScanUnavailableError } from '../antivirus/clamd';
import { abortableSleep } from '../async/abortable-sleep';
import { currentContext, requestContext } from '../logging/context';
import type { Logger } from '../logging/logger';
import { OutageLog } from '../logging/outage';
import { isDuplicateKey } from '../outbox/relay';

/**
 * The job queue of the monolith (R17, AS-02): a small queue over Mongo instead of a broker. A job document is written in
 * the same transaction as the data that needs it (and the outbox), taken by an atomic findOneAndUpdate with a lease,
 * retried with exponential backoff up to a limit of attempts, then dead-lettered (state `dead`, alert log line). Each
 * kind has its own concurrency limit and the worker runs on its own connection pool (bulkhead, T-B3-05, T-B4-07).
 */
export const JOBS_COLLECTION = 'kit_jobs';

export type JobState = 'queued' | 'running' | 'succeeded' | 'dead';

export interface JobFailure {
  readonly attempt: number;
  readonly at: Date;
  readonly error: string;
  /** When the next attempt may run; absent on the last (dead-letter) failure. */
  readonly retryAt?: Date;
}

export interface JobDocument<P = unknown> {
  _id: string;
  kind: string;
  payload: P;
  state: JobState;
  attempts: number;
  /**
   * How many of the attempts failed because the antivirus did not answer (`scanRetry`), and since when in the present
   * outage: a failure of another kind clears the time.
   */
  scanFailures?: number;
  scanFailedAt?: Date;
  /** Overrides the handler's maxAttempts for this job. */
  maxAttempts?: number;
  runAt: Date;
  leaseUntil: Date | null;
  leaseOwner: string | null;
  correlationId: string;
  createdAt: Date;
  updatedAt: Date;
  startedAt?: Date;
  finishedAt?: Date;
  /** At most one queued/running job per key (recurring jobs); removed when the job finishes. */
  dedupeKey?: string;
  /** The last few failures (diagnostics of a dead-lettered job). */
  failures: JobFailure[];
}

export interface EnqueueInput<P> {
  /** The job's id, for a caller that has to find the job of its own document later; default a random UUID. */
  readonly id?: string;
  readonly kind: string;
  readonly payload: P;
  readonly runAt?: Date;
  readonly maxAttempts?: number;
  readonly dedupeKey?: string;
}

/** Finished jobs are deleted after this (TTL); dead jobs stay until handled (retention with #110). */
export const SUCCEEDED_JOB_RETENTION_S = 7 * 24 * 3600;
const MAX_FAILURES_KEPT = 10;

/** The producer side: modules enqueue jobs, normally inside their transaction (`session`). */
export class JobQueue {
  private readonly listeners = new Set<() => void>();

  constructor(private readonly db: Db) {}

  /** The job id, or null when a job with the same dedupeKey is already queued or running. */
  async enqueue<P>(input: EnqueueInput<P>, options: { readonly session?: ClientSession } = {}): Promise<string | null> {
    const now = new Date();
    const doc: JobDocument<P> = {
      _id: input.id ?? randomUUID(),
      kind: input.kind,
      payload: input.payload,
      state: 'queued',
      attempts: 0,
      runAt: input.runAt ?? now,
      leaseUntil: null,
      leaseOwner: null,
      correlationId: currentContext()?.traceId ?? randomUUID(),
      createdAt: now,
      updatedAt: now,
      failures: [],
      ...(input.maxAttempts === undefined ? {} : { maxAttempts: input.maxAttempts }),
      ...(input.dedupeKey === undefined ? {} : { dedupeKey: input.dedupeKey }),
    };
    try {
      await this.db
        .collection<JobDocument<P>>(JOBS_COLLECTION)
        .insertOne(doc, options.session === undefined ? {} : { session: options.session });
    } catch (e) {
      if (input.dedupeKey !== undefined && isDuplicateKey(e)) return null;
      throw e;
    }
    // In a transaction the job is visible only after commit; the worker's poll picks it up then at the latest.
    for (const l of this.listeners) l();
    return doc._id;
  }

  /** Wake-up hint for an in-process worker (saves a poll interval). */
  onEnqueue(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async ensureIndexes(): Promise<void> {
    const jobs = this.db.collection<JobDocument>(JOBS_COLLECTION);
    await jobs.createIndex({ kind: 1, state: 1, runAt: 1 });
    await jobs.createIndex({ kind: 1, state: 1, leaseUntil: 1 });
    await jobs.createIndex(
      { dedupeKey: 1 },
      { unique: true, partialFilterExpression: { dedupeKey: { $exists: true } } },
      undefined,
    );
    await jobs.createIndex(
      { finishedAt: 1 },
      { expireAfterSeconds: SUCCEEDED_JOB_RETENTION_S, partialFilterExpression: { state: 'succeeded' } },
      undefined,
    );
  }
}

export interface JobContext<P = unknown> {
  readonly id: string;
  readonly kind: string;
  readonly payload: P;
  /** 1 on the first run. */
  readonly attempt: number;
  readonly maxAttempts: number;
  /** Aborted on timeout, on shutdown and when the lease is lost: stop and throw. */
  readonly signal: AbortSignal;
  /** The worker's own client (separate pool from request handling, bulkhead). */
  readonly client: MongoClient;
  readonly db: Db;
  /**
   * Fencing: throws unless this worker still holds this attempt's lease. Call it inside the transaction of the
   * handler's final writes (with that session): the write on the job document conflicts with a concurrent takeover, so
   * a stale handler (lease lost, e.g. after a long pause) can never commit after another worker took the job over.
   */
  fence(session?: ClientSession): Promise<void>;
}

export type JobHandler<P = unknown> = (job: JobContext<P>) => Promise<void>;

export interface ScanRetry {
  readonly maxAttempts: number;
  readonly backoffMaxMs: number;
  /** No further attempt once one outage has lasted this long from its first failure, however long an attempt takes. */
  readonly windowMs: number;
}

export interface JobKindOptions {
  /** Jobs of this kind running at once in this process (AS-02). */
  readonly concurrency?: number;
  /** Attempts before dead-letter. */
  readonly maxAttempts?: number;
  /** An attempt longer than this is aborted and counts as failed (T-B3-05). */
  readonly timeoutMs?: number;
  /** Backoff before attempt n+1: base · 2^(n-1), capped at max. */
  readonly backoffBaseMs?: number;
  readonly backoffMaxMs?: number;
  /**
   * The limits for an attempt that failed because the antivirus did not answer (`VirusScanUnavailableError`, #723):
   * it is expected back, so more attempts, closer together. Such failures are counted apart: every other failure
   * keeps the limits above, as if they had not happened.
   */
  readonly scanRetry?: ScanRetry;
  /** Called once when a job of this kind is dead-lettered (e.g. the operation becomes failed). */
  readonly onDead?: (job: JobDocument, error: unknown) => Promise<void>;
  /**
   * A handler still running this long after its timeout is stuck (it ignores its signal, which AS-07 forbids): an
   * error-level `job-stuck` alert is logged once. Its slot stays taken (DEVCR M2) until it stops or the process restarts.
   * Default 2 × timeoutMs.
   */
  readonly stuckGraceMs?: number;
  /**
   * The handler returns normally only once its outcome is stored. Such a return then succeeds the job even after the
   * timeout or a shutdown, so finished work is neither retried nor dead-lettered for them (#566). A process that ends
   * before the job is written still leaves it to its lease: run again, or dead-lettered after the last attempt.
   */
  readonly returnSettles?: boolean;
}

interface Registration {
  readonly handler: JobHandler;
  readonly concurrency: number;
  readonly maxAttempts: number;
  readonly timeoutMs: number;
  readonly backoffBaseMs: number;
  readonly backoffMaxMs: number;
  readonly scanRetry: ScanRetry | undefined;
  readonly onDead: JobKindOptions['onDead'];
  readonly stuckGraceMs: number;
  readonly returnSettles: boolean;
  running: number;
}

export interface QueueWorkerOptions {
  readonly pollMs?: number;
  readonly leaseMs?: number;
  /** All kinds together (the size of the separate pool). */
  readonly maxConcurrency?: number;
  readonly owner?: string;
  /**
   * stop(): after the grace the running handlers are aborted; this long more is given to those that honour the abort.
   * Handlers still running then are stuck: stop() returns anyway and leaves their jobs leased (no longer renewed), so
   * another instance takes them over when the lease runs out (DEVCR n1).
   */
  readonly abortWaitMs?: number;
}

export const DEFAULT_JOB_OPTIONS = {
  concurrency: 1,
  maxAttempts: 3,
  timeoutMs: 10 * 60_000,
  backoffBaseMs: 5_000,
  backoffMaxMs: 10 * 60_000,
} as const;

class ShutdownError extends Error {
  constructor() {
    super('worker shutting down');
    this.name = 'ShutdownError';
  }
}

export class LeaseLostError extends Error {
  constructor() {
    super('job lease lost');
    this.name = 'LeaseLostError';
  }
}

export class JobTimeoutError extends Error {
  constructor(ms: number) {
    super(`job attempt exceeded ${ms} ms`);
    this.name = 'JobTimeoutError';
  }
}

export function backoffMs(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** (attempt - 1));
}

/**
 * The consumer side: polls for due jobs of the registered kinds and runs them within the limits. One per process; in
 * v1 the app process (ADR 0001: no seventh component), separated from request handling by its own Mongo pool and its
 * concurrency limits.
 */
export class QueueWorker {
  private readonly kinds = new Map<string, Registration>();
  private readonly pollMs: number;
  private readonly leaseMs: number;
  private readonly maxConcurrency: number;
  readonly owner: string;
  private running = 0;
  private readonly active = new Set<Promise<void>>();
  private readonly shutdown = new AbortController();
  private loop: Promise<void> | undefined;
  private wake: (() => void) | undefined;
  private unsubscribe: (() => void) | undefined;
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(
    private readonly client: MongoClient,
    private readonly db: Db,
    private readonly logger: Logger,
    options: QueueWorkerOptions = {},
  ) {
    this.pollMs = options.pollMs ?? 1_000;
    this.leaseMs = options.leaseMs ?? 60_000;
    this.maxConcurrency = options.maxConcurrency ?? 4;
    this.owner = options.owner ?? `worker-${randomUUID()}`;
    this.abortWaitMs = options.abortWaitMs ?? 1_000;
  }

  register<P>(kind: string, handler: JobHandler<P>, options: JobKindOptions = {}): void {
    if (this.kinds.has(kind)) throw new Error(`job kind ${kind} registered twice`);
    const concurrency = options.concurrency ?? DEFAULT_JOB_OPTIONS.concurrency;
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error(`job kind ${kind}: concurrency must be ≥ 1`);
    this.kinds.set(kind, {
      handler: handler as JobHandler,
      concurrency,
      maxAttempts: options.maxAttempts ?? DEFAULT_JOB_OPTIONS.maxAttempts,
      timeoutMs: options.timeoutMs ?? DEFAULT_JOB_OPTIONS.timeoutMs,
      backoffBaseMs: options.backoffBaseMs ?? DEFAULT_JOB_OPTIONS.backoffBaseMs,
      backoffMaxMs: options.backoffMaxMs ?? DEFAULT_JOB_OPTIONS.backoffMaxMs,
      scanRetry: options.scanRetry,
      onDead: options.onDead,
      stuckGraceMs: options.stuckGraceMs ?? 2 * (options.timeoutMs ?? DEFAULT_JOB_OPTIONS.timeoutMs),
      returnSettles: options.returnSettles ?? false,
      running: 0,
    });
  }

  /** Enqueues `kind` every `everyMs` while running; at most one such job waits at a time (dedupeKey). */
  every(queue: JobQueue, kind: string, everyMs: number): void {
    const tick = () =>
      void queue
        .enqueue({ kind, payload: {}, dedupeKey: `recurring:${kind}` })
        .catch((e: unknown) => this.logger.warn({ 'event.dataset': 'mish.queue', err: e }, 'recurring enqueue failed'));
    const timer = setInterval(tick, everyMs);
    timer.unref();
    this.timers.add(timer);
    tick();
  }

  /** Claims and starts as many due jobs as the limits allow; returns how many were started. */
  async tick(): Promise<number> {
    let started = 0;
    for (const [kind, reg] of this.kinds) {
      while (!this.shutdown.signal.aborted && reg.running < reg.concurrency && this.running < this.maxConcurrency) {
        // Reserve the slot before the claim, so concurrent ticks cannot overshoot the limits.
        reg.running++;
        this.running++;
        let job: JobDocument | null;
        try {
          job = await this.claim(kind);
        } catch (e) {
          reg.running--;
          this.running--;
          throw e;
        }
        if (job === null) {
          reg.running--;
          this.running--;
          break;
        }
        started++;
        // A run rejects when its outcome cannot be written (a Mongo outage). Nobody else awaits it, and an unhandled
        // rejection would end the process (#557). The job stays `running` and is claimed again when its lease ends:
        // delivery is at least once, so a handler has to bear a second run.
        const run = this.execute(job, reg)
          .catch((e: unknown) =>
            this.logger.warn(
              {
                'event.dataset': 'mish.queue',
                'event.action': 'job-outcome-unrecorded',
                'mish.job.id': job._id,
                'mish.job.kind': job.kind,
                'mish.attempts': job.attempts,
                err: e,
              },
              'job outcome not written; the job is left to its lease',
            ),
          )
          .finally(() => {
            reg.running--;
            this.running--;
            this.active.delete(run);
            this.wake?.();
          });
        this.active.add(run);
      }
    }
    return started;
  }

  /** Resolves when no job is running (tests). */
  async idle(): Promise<void> {
    while (this.active.size > 0) await Promise.all([...this.active]);
  }

  /** Runs due jobs until none is left (tests). */
  async drain(): Promise<void> {
    for (;;) {
      const started = await this.tick();
      if (started === 0 && this.active.size === 0) return;
      if (started === 0) await Promise.race([...this.active]);
    }
  }

  start(queue?: JobQueue): void {
    if (this.loop !== undefined) return;
    this.unsubscribe = queue?.onEnqueue(() => this.wake?.());
    const signal = this.shutdown.signal;
    const outage = new OutageLog(this.logger, 'mish.queue');
    this.loop = (async () => {
      while (!signal.aborted) {
        try {
          await this.tick();
          outage.succeeded();
        } catch (e) {
          outage.failed(e, 'queue poll failed');
        }
        await abortableSleep(this.pollMs, signal, (wake) => (this.wake = wake));
        this.wake = undefined;
      }
    })();
  }

  /** Stops claiming, gives running jobs `graceMs`, then aborts them; aborted jobs go back to the queue uncounted. */
  async stop(graceMs = 10_000): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    this.timers.clear();
    this.unsubscribe?.();
    this.shutdown.abort();
    await this.loop;
    this.loop = undefined;
    const all = Promise.all([...this.active]);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([all, new Promise((r) => (timer = setTimeout(r, graceMs)))]);
    clearTimeout(timer);
    for (const abort of this.aborts) abort();
    await Promise.race([all, new Promise((r) => (timer = setTimeout(r, this.abortWaitMs)))]);
    clearTimeout(timer);
    // Still running after the abort: stuck. Do not wait for them (shutdown must finish before SIGKILL); stop renewing
    // their leases and never write their outcome from here, so the job is taken over elsewhere after the lease.
    if (this.abandons.size > 0) {
      this.logger.error(
        { 'event.dataset': 'mish.queue', 'event.action': 'job-stuck', 'mish.jobs': this.abandons.size },
        'stopping with stuck job handlers; their jobs are left to lease expiry',
      );
      for (const abandon of [...this.abandons]) abandon();
    }
    // Every write this instance has on the wire (lease renewals, outcomes) lands before stop() resolves, so "no longer
    // renewed" holds exactly from then on (DEVCR r3-1). Bounded like the rest: a write cannot outlive abortWaitMs.
    const deadline = Date.now() + this.abortWaitMs;
    while (this.writes.size > 0 && Date.now() < deadline) {
      await Promise.race([
        Promise.allSettled([...this.writes]),
        new Promise((r) => (timer = setTimeout(r, deadline - Date.now()))),
      ]);
      clearTimeout(timer);
    }
  }

  /** Writes of this worker on the wire; stop() waits for them. */
  private readonly writes = new Set<Promise<unknown>>();

  private track<T>(write: Promise<T>): Promise<T> {
    this.writes.add(write);
    const done = () => this.writes.delete(write);
    write.then(done, done);
    return write;
  }

  private readonly aborts = new Set<() => void>();
  private readonly abandons = new Set<() => void>();
  private readonly abortWaitMs: number;

  private async claim(kind: string): Promise<JobDocument | null> {
    const now = new Date();
    return this.db.collection<JobDocument>(JOBS_COLLECTION).findOneAndUpdate(
      {
        kind,
        $or: [
          { state: 'queued', runAt: { $lte: now } },
          // A worker that died mid-job: its lease ran out, the job is taken over (and the attempt counts).
          { state: 'running', leaseUntil: { $lt: now } },
        ],
      },
      {
        $set: {
          state: 'running',
          leaseUntil: new Date(now.getTime() + this.leaseMs),
          leaseOwner: this.owner,
          startedAt: now,
          updatedAt: now,
        },
        $inc: { attempts: 1 },
      },
      { sort: { runAt: 1 }, returnDocument: 'after' },
    );
  }

  private async execute(job: JobDocument, reg: Registration): Promise<void> {
    const maxAttempts = job.maxAttempts ?? reg.maxAttempts;
    const jobs = this.db.collection<JobDocument>(JOBS_COLLECTION);
    // The attempt number is part of the lease: the same worker may run the job again (attempt n+2 after a takeover and
    // a requeue) while a stale attempt still runs; owner and state then match, only the attempt tells them apart (n2).
    const mine = { _id: job._id, leaseOwner: this.owner, state: 'running' as const, attempts: job.attempts };
    if (job.attempts - (job.scanFailures ?? 0) > maxAttempts) {
      // Taken over after crashes more often than allowed: a job that kills its worker must not loop forever.
      const counted = job.attempts - (job.scanFailures ?? 0);
      await this.dead(job, reg, new Error('attempts exhausted by lost leases'), counted, maxAttempts);
      return;
    }
    const controller = new AbortController();
    let stuck: NodeJS.Timeout | undefined;
    const timeout = setTimeout(() => {
      controller.abort(new JobTimeoutError(reg.timeoutMs));
      this.logger.warn(
        { 'event.dataset': 'mish.queue', 'mish.job.id': job._id, 'mish.job.kind': job.kind },
        'job attempt timed out; its slot stays taken until the handler stops',
      );
      stuck = setTimeout(
        () =>
          // #96: what the alert matches. The slot stays taken (M2): a stuck handler costs one slot until restart.
          this.logger.error(
            {
              'event.dataset': 'mish.queue',
              'event.action': 'job-stuck',
              'mish.job.id': job._id,
              'mish.job.kind': job.kind,
              'mish.attempts': job.attempts,
            },
            'job handler ignores its abort signal; its slot stays taken until it stops or the process restarts',
          ),
        reg.stuckGraceMs,
      );
    }, reg.timeoutMs);
    const abortShutdown = () => controller.abort(new ShutdownError());
    this.aborts.add(abortShutdown);
    let leaseLost = false;
    // The lease is renewed until the handler has settled, even after a timeout: nobody else may start the job while
    // this handler can still write (DEVCR M2).
    const renew = setInterval(
      () =>
        void this.track(jobs.updateOne(mine, { $set: { leaseUntil: new Date(Date.now() + this.leaseMs) } }))
          .then((r) => {
            if (r.matchedCount === 0) {
              leaseLost = true;
              controller.abort(new LeaseLostError());
            }
          })
          // eslint-disable-next-line mish/no-dropped-rejection -- the next renewal tries again; a lost lease is seen by matchedCount
          .catch(() => undefined),
      Math.max(10, Math.floor(this.leaseMs / 3)),
    );
    let abandoned = false;
    const abandon = () => {
      abandoned = true;
      clearInterval(renew);
      clearTimeout(stuck);
    };
    this.abandons.add(abandon);
    const fence = async (session?: ClientSession): Promise<void> => {
      const r = await jobs.updateOne(
        mine,
        { $set: { updatedAt: new Date() } },
        session === undefined ? {} : { session },
      );
      if (r.matchedCount === 0) throw new LeaseLostError();
    };
    let outcome: { ok: true } | { ok: false; error: unknown };
    try {
      await requestContext.run({ traceId: job.correlationId }, () =>
        reg.handler({
          id: job._id,
          kind: job.kind,
          payload: job.payload,
          attempt: job.attempts,
          maxAttempts,
          signal: controller.signal,
          client: this.client,
          db: this.db,
          fence,
        }),
      );
      outcome = { ok: true };
    } catch (e) {
      outcome = { ok: false, error: e };
    } finally {
      clearTimeout(timeout);
      clearTimeout(stuck);
      clearInterval(renew);
      this.aborts.delete(abortShutdown);
      this.abandons.delete(abandon);
    }
    if (abandoned) return; // stop() gave up on this handler: its job is left to lease expiry
    // Decided only now that the handler has settled; the slot was held the whole time (DEVCR M2). An abort (timeout,
    // shutdown, lost lease) decides the attempt even if the handler returned normally afterwards (but returnSettles).
    if (controller.signal.aborted && !(reg.returnSettles && outcome.ok))
      outcome = { ok: false, error: controller.signal.reason };
    if (leaseLost || (!outcome.ok && outcome.error instanceof LeaseLostError)) return; // someone else owns it now
    if (outcome.ok) {
      await this.track(
        jobs.updateOne(mine, {
          $set: {
            state: 'succeeded',
            finishedAt: new Date(),
            updatedAt: new Date(),
            leaseUntil: null,
            leaseOwner: null,
          },
          $unset: { dedupeKey: '' },
        }),
      );
      return;
    }
    if (outcome.error instanceof ShutdownError) {
      await this.track(
        jobs.updateOne(mine, {
          $set: { state: 'queued', runAt: new Date(), leaseUntil: null, leaseOwner: null, updatedAt: new Date() },
          $inc: { attempts: -1 },
        }),
      );
      return;
    }
    await this.failed(job, reg, outcome.error, maxAttempts);
  }

  private async failed(job: JobDocument, reg: Registration, error: unknown, maxAttempts: number): Promise<void> {
    const scan = error instanceof VirusScanUnavailableError ? reg.scanRetry : undefined;
    const limit = scan?.maxAttempts ?? maxAttempts;
    const now = new Date();
    // Failures of this kind so far, this one included.
    const scanFailures = job.scanFailures ?? 0;
    const count = scan === undefined ? job.attempts - scanFailures : scanFailures + 1;
    const scanFailedAt = job.scanFailedAt ?? now;
    const overdue = scan !== undefined && now.getTime() - scanFailedAt.getTime() >= scan.windowMs;
    if (count >= limit || overdue) return this.dead(job, reg, error, count, limit);
    const retryAt = new Date(
      now.getTime() + backoffMs(count, reg.backoffBaseMs, scan?.backoffMaxMs ?? reg.backoffMaxMs),
    );
    const r = await this.track(
      this.db.collection<JobDocument>(JOBS_COLLECTION).updateOne(
        { _id: job._id, leaseOwner: this.owner, state: 'running', attempts: job.attempts },
        {
          $set: {
            state: 'queued',
            runAt: retryAt,
            leaseUntil: null,
            leaseOwner: null,
            updatedAt: now,
            ...(scan === undefined ? {} : { scanFailures: count, scanFailedAt }),
          },
          // The attempt got past the antivirus or failed before it: the next outage has its own window.
          ...(scan === undefined ? { $unset: { scanFailedAt: '' } } : {}),
          $push: {
            failures: {
              $each: [{ attempt: job.attempts, at: now, error: describe(error), retryAt }],
              $slice: -MAX_FAILURES_KEPT,
            },
          },
        },
      ),
    );
    if (r.matchedCount === 0) return; // the job is no longer ours (lease taken over): its owner decides (DEVCR m1)
    this.logger.warn(
      {
        'event.dataset': 'mish.queue',
        'mish.job.id': job._id,
        'mish.job.kind': job.kind,
        'mish.attempts': job.attempts,
        'error.message': describe(error),
      },
      'job failed; will retry',
    );
  }

  /** `counted` and `maxAttempts` are of the same kind of failure, for the alert line. */
  private async dead(
    job: JobDocument,
    reg: Registration,
    error: unknown,
    counted: number,
    maxAttempts: number,
  ): Promise<void> {
    const now = new Date();
    const r = await this.track(
      this.db.collection<JobDocument>(JOBS_COLLECTION).updateOne(
        { _id: job._id, leaseOwner: this.owner, state: 'running', attempts: job.attempts },
        {
          $set: { state: 'dead', finishedAt: now, updatedAt: now, leaseUntil: null, leaseOwner: null },
          $unset: { dedupeKey: '' },
          $push: {
            failures: {
              $each: [{ attempt: job.attempts, at: now, error: describe(error) }],
              $slice: -MAX_FAILURES_KEPT,
            },
          },
        },
      ),
    );
    // Not ours any more: no alert and no onDead for a job another worker is still running (DEVCR m1).
    if (r.matchedCount === 0) return;
    // AS-02 + #96: dead-letter raises an alert; this line is what the alert matches.
    this.logger.error(
      {
        'event.dataset': 'mish.queue',
        'event.action': 'dead-letter',
        'mish.job.id': job._id,
        'mish.job.kind': job.kind,
        'mish.attempts': counted,
        'mish.max_attempts': maxAttempts,
        'error.message': describe(error),
      },
      'job dead-lettered',
    );
    try {
      await reg.onDead?.(job, error);
    } catch (e) {
      this.logger.error({ 'event.dataset': 'mish.queue', 'mish.job.id': job._id, err: e }, 'onDead hook failed');
    }
  }
}

function describe(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}
