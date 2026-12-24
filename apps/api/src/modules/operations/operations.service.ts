import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, Collection, Db, Filter, MongoClient } from 'mongodb';
import {
  err,
  JobQueue,
  JobTimeoutError,
  KIT_CONFIG,
  KIT_LOGGER,
  KIT_MONGO,
  KIT_WORKER_MONGO,
  ok,
  QueueWorker,
  toProblem,
  type AppConfig,
  type AppError,
  type JobContext,
  type JobDocument,
  type Logger,
  type PendingFilter,
  type Principal,
  type Problem,
  type Result,
  type ScanRetry,
} from '@mish/service-kit';
import {
  OPERATIONS_COLLECTION,
  STEP,
  toView,
  type ListQuery,
  type OperationDocument,
  type OperationKind,
  type OperationProgress,
  type OperationResource,
  type OperationView,
} from './operation';
import { watchCancel } from './cancel-watcher';
import { FAILED_OPERATIONS_EVERY_MS, FAILED_OPERATIONS_JOB, findAbandoned } from './failed-operations';

/** What a kind's job sees: the operation, progress reporting, and a signal that fires on cancel, timeout or shutdown. */
export interface OperationContext<P> {
  readonly operationId: string;
  readonly payload: P;
  readonly attempt: number;
  /** Aborted when cancelling was requested (reason OperationCancelledError), on timeout and on shutdown. */
  readonly signal: AbortSignal;
  /**
   * Step code and percent (never decreases, OPS-002); percent null = cannot be estimated. No need to report 100 at the
   * end: a succeeded operation reports `{ percent: 100 }` on its own (#318).
   */
  progress(percent: number | null, step?: string, params?: Record<string, unknown>): Promise<void>;
  /** The worker's own pool (bulkhead). */
  readonly client: MongoClient;
  readonly db: Db;
  /** Lease fencing for the kind's own transactional writes (see JobContext.fence): call it inside the transaction. */
  fence(session?: ClientSession): Promise<void>;
  /**
   * Ends the operation inside the kind's own transaction, so the work and its final state commit together and a later
   * run of the job finds nothing to do (#566). Both check the lease fence; both throw, which aborts the transaction,
   * when the operation has already ended.
   */
  succeed(session: ClientSession, outcome: OperationOutcome): Promise<void>;
  fail(session: ClientSession, error: AppError): Promise<void>;
}

/** What a kind may return: the resource alone, or the resource with a kind-specific result (`Operation.result`). */
export interface OperationOutcome {
  readonly resource?: OperationResource | null;
  readonly result: unknown;
}

/** Whether the last failure a dead job recorded was its timeout (the queue writes `<name>: <message>`). */
const timedOut = (job: JobDocument | undefined): boolean =>
  job?.failures.at(-1)?.error.startsWith(`${new JobTimeoutError(0).name}:`) === true;

const isOutcome = (value: OperationResource | OperationOutcome): value is OperationOutcome => 'result' in value;

/** An operation as the kind's clean-up sees it: `onFailed` (#522) and `onFinished` (#566). */
export interface OperationFailure<P> {
  readonly operationId: string;
  /** The input the operation was started with. */
  readonly payload: P;
  /** The worker's own pool (bulkhead). */
  readonly client: MongoClient;
  readonly db: Db;
}

export interface OperationKindDefinition<P> {
  /**
   * Does the work. Return the resulting resource (or nothing); throw OperationFailedError for a final failure the
   * user sees (`failed` with error code); any other error is retried by the queue with backoff and, when attempts run
   * out, ends the operation as failed (OPERATION_TIMED_OUT when the last attempt timed out, else INTERNAL_ERROR; see
   * onFailed). On cancel the signal aborts: clean up what was written
   * (compensation, OPS-004) and throw.
   */
  run(context: OperationContext<P>): Promise<OperationResource | OperationOutcome | void>;
  /**
   * The clean-up of an operation that no attempt will finish: its job is dead (errors, timeouts, lost leases) or gone.
   * Called before the operation becomes `failed`; while it throws, the operation stays unfinished and the periodic
   * check calls it again. It runs without a lease, possibly twice and in two processes at once, late, and while a stale
   * attempt still runs: every write must be conditional on the data still belonging to this operation, and what an
   * attempt has committed stays. A final failure thrown by `run` (OperationFailedError) does not come here.
   * `error` is the reason the operation is about to fail with.
   */
  onFailed?(failure: OperationFailure<P> & { readonly error: Problem }): Promise<void>;
  /**
   * Removes what only an unfinished operation needs, e.g. the uploaded file. Called after a job wrote the final state,
   * and again when a repeated job finds the operation finished or is dead-lettered after it, so it must be safe to
   * repeat. Deleting such data any earlier would leave a second run unable to reach the same result (#566).
   */
  onFinished?(operation: OperationFailure<P>): Promise<void>;
  /** The kind allows cancelling (OPS-004). */
  readonly cancellable: boolean;
  readonly concurrency?: number;
  readonly maxAttempts?: number;
  readonly timeoutMs?: number;
  readonly backoffBaseMs?: number;
  /** JobKindOptions.scanRetry: the limits while the antivirus does not answer. */
  readonly scanRetry?: ScanRetry;
}

/** A final failure of an operation (`failed`, error = Problem with code and params). Not retried. */
export class OperationFailedError extends Error {
  constructor(readonly error: AppError) {
    super(`operation failed: ${error.code}`);
    this.name = 'OperationFailedError';
  }
}

export class OperationCancelledError extends Error {
  constructor() {
    super('operation cancelled');
    this.name = 'OperationCancelledError';
  }
}

export const operationJobKind = (kind: OperationKind): string => `operation:${kind}`;

interface OperationJobPayload {
  readonly operationId: string;
  readonly input: unknown;
}

/**
 * The progress of every succeeded operation (#318), whatever its kind reported last (a kind's steps may end below
 * 100, or it could not estimate at all). No `step`: `step` is the code of the *current* step (common.yaml) and a
 * finished operation has none, so a client never shows a stale step such as `EXPORTING` next to `succeeded`.
 */
const SUCCEEDED_PROGRESS: OperationProgress = { percent: 100 };

/** How often a running job looks for a cancel request made by another process (in-process requests are immediate). */
const CANCEL_POLL_MS = 1_000;
/** A cancel check unanswered this long (a half-dead connection) no longer holds up the next one. */
const CANCEL_CHECK_TIMEOUT_MS = 5_000;

/**
 * The operations module's core (AS-01, OPS-001..006): modules start an operation in their transaction (the operation
 * document and its job commit with their data), register what a kind does, and the module serves reading, SSE and
 * cancelling. Every state change is a conditional write on a non-terminal state, so exactly one terminal state wins
 * any race (worker finish vs. cancel) and a terminal state never changes (OPS-002).
 */
@Injectable()
export class OperationsService implements OnModuleInit, OnApplicationBootstrap {
  private readonly changes = new EventEmitter().setMaxListeners(0);
  private readonly kinds = new Map<OperationKind, OperationKindDefinition<unknown>>();

  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
    @Inject(KIT_WORKER_MONGO) private readonly workerMongo: MongoClient,
    private readonly queue: JobQueue,
    private readonly worker: QueueWorker,
  ) {}

  private get collection(): Collection<OperationDocument> {
    return this.mongo.db().collection<OperationDocument>(OPERATIONS_COLLECTION);
  }

  async onModuleInit(): Promise<void> {
    // Index creation must not block startup when Mongo is down (readiness reports it); the list query works without.
    void this.collection
      .createIndexes([
        { key: { initiatorId: 1, created: -1 } },
        { key: { created: -1 } },
        // The unfinished operations of the periodic clean-up (failed-operations.ts).
        { key: { state: 1, checkedAt: 1 } },
      ])
      .catch((e: unknown) =>
        this.logger.warn({ 'event.dataset': 'mish.operations', err: e }, 'operation indexes not created'),
      );
    this.worker.register(FAILED_OPERATIONS_JOB, (job) => this.cleanUpAbandoned(job), {
      concurrency: 1,
      maxAttempts: 3,
      timeoutMs: 5 * 60_000,
      backoffBaseMs: 10_000,
    });
  }

  onApplicationBootstrap(): void {
    if (this.config.WORKERS_ENABLED) this.worker.every(this.queue, FAILED_OPERATIONS_JOB, FAILED_OPERATIONS_EVERY_MS);
  }

  /** Called by a module in its onModuleInit. */
  registerKind<P>(kind: OperationKind, definition: OperationKindDefinition<P>): void {
    if (this.kinds.has(kind)) throw new Error(`operation kind ${kind} registered twice`);
    this.kinds.set(kind, definition as OperationKindDefinition<unknown>);
    this.worker.register<OperationJobPayload>(operationJobKind(kind), (job) => this.runJob(kind, job), {
      // The heavy kind takes its limit from the config (T-B4-07) unless the definition sets one.
      concurrency:
        definition.concurrency ?? (kind === 'model-processing' ? this.config.QUEUE_MODEL_PROCESSING_CONCURRENCY : 1),
      ...(definition.maxAttempts === undefined ? {} : { maxAttempts: definition.maxAttempts }),
      ...(definition.timeoutMs === undefined ? {} : { timeoutMs: definition.timeoutMs }),
      ...(definition.backoffBaseMs === undefined ? {} : { backoffBaseMs: definition.backoffBaseMs }),
      ...(definition.scanRetry === undefined ? {} : { scanRetry: definition.scanRetry }),
      // runJob returns only once the operation has ended, however long that took.
      returnSettles: true,
      onDead: async (job, error) => {
        const { operationId } = job.payload as OperationJobPayload;
        const operation = await this.collection.findOne({ _id: operationId, state: { $in: ['queued', 'running'] } });
        if (operation === null) {
          // Ended already, but its clean-up may not be through: the process stopped on the last attempt, or
          // `onFinished` threw there. No handler runs again for a dead job.
          await definition.onFinished?.({
            operationId,
            payload: (job.payload as OperationJobPayload).input as P,
            client: this.workerMongo,
            db: this.workerMongo.db(),
          });
          return;
        }
        await this.abandon(operation, error instanceof JobTimeoutError, {
          client: this.workerMongo,
          db: this.workerMongo.db(),
        });
      },
    });
  }

  /**
   * OPS-001: creates the operation (`queued`) and its job. Call it in the module's transaction and pass its session, so
   * the operation, the job and the module's data commit together (the periodic clean-up takes an operation without a
   * job for abandoned, #522); the HTTP route then answers 202 + Location.
   */
  async start<P>(
    session: ClientSession,
    input: {
      readonly kind: OperationKind;
      readonly initiatorId: string;
      readonly input: P;
      readonly resource?: OperationResource;
    },
  ): Promise<OperationView> {
    const definition = this.kinds.get(input.kind);
    if (definition === undefined) throw new Error(`operation kind ${input.kind} has no registered job`);
    const now = new Date();
    const doc: OperationDocument = {
      _id: randomUUID(),
      kind: input.kind,
      state: 'queued',
      progress: null,
      resource: input.resource ?? null,
      error: null,
      kindCancellable: definition.cancellable,
      cancelRequested: false,
      initiatorId: input.initiatorId,
      input: input.input,
      // A new operation queues behind those waiting for the clean-up's look, never ahead of them.
      checkedAt: now,
      created: now,
      updated: null,
      finished: null,
      seq: 1,
    };
    await this.collection.insertOne(doc, { session });
    await this.queue.enqueue<OperationJobPayload>(
      // The job has the operation's id: the periodic clean-up finds it without another index.
      { id: doc._id, kind: operationJobKind(input.kind), payload: { operationId: doc._id, input: input.input } },
      { session },
    );
    return toView(doc);
  }

  /**
   * An operation that is finished when it is created (`succeeded`, no job): for a route whose contract always answers
   * 202 with an operation but whose work here was synchronous (updateModel without files, model.yaml), so the client
   * keeps one code path and has nothing to follow.
   */
  async startFinished(
    session: ClientSession | undefined,
    input: { readonly kind: OperationKind; readonly initiatorId: string; readonly resource?: OperationResource },
  ): Promise<OperationView> {
    const now = new Date();
    const doc: OperationDocument = {
      _id: randomUUID(),
      kind: input.kind,
      state: 'succeeded',
      progress: SUCCEEDED_PROGRESS,
      resource: input.resource ?? null,
      error: null,
      kindCancellable: false,
      cancelRequested: false,
      initiatorId: input.initiatorId,
      created: now,
      updated: now,
      finished: now,
      seq: 1,
    };
    await this.collection.insertOne(doc, session === undefined ? {} : { session });
    return toView(doc);
  }

  get(id: string): Promise<OperationDocument | null> {
    return this.collection.findOne({ _id: id });
  }

  /** Listing as a filter (README "výpisy nevracejí 403", OPS-003): own operations, or all for an unrestricted caller. */
  async list(
    query: ListQuery,
    filter: PendingFilter,
    principal: Principal,
  ): Promise<{ elements: OperationView[]; total: number; page: number }> {
    const where: Filter<OperationDocument> = {};
    if (!filter.unrestricted) {
      const alternatives = filter.anyOf.map(({ when }) => {
        const clause: Filter<OperationDocument> = {};
        for (const condition of when) {
          if (condition === 'initiator') clause.initiatorId = principal.sub;
          // Fail closed: a condition this list cannot express would otherwise be dropped.
          else throw new Error(`listOperations cannot filter by condition ${condition}`);
        }
        return clause;
      });
      if (alternatives.length === 0) return { elements: [], total: 0, page: query.page };
      where.$or = alternatives;
    }
    if (query.state !== undefined) where.state = { $eq: query.state };
    if (query.kind !== undefined) where.kind = { $eq: query.kind };
    const [docs, total] = await Promise.all([
      this.collection
        .find(where)
        .sort({ created: -1, _id: -1 })
        .skip(query.page * query.size)
        .limit(query.size)
        .toArray(),
      this.collection.countDocuments(where),
    ]);
    return { elements: docs.map(toView), total, page: query.page };
  }

  /**
   * OPS-004, decision W7-B: the `cancellable` condition is decided here, atomically with the write, not in the guard.
   * queued → cancelled at once; running → cancel requested (the job compensates, then `cancelled`); a repeated request
   * or an already cancelled operation → accepted again (idempotent); succeeded/failed, or a kind that cannot be
   * cancelled → 409 OPERATION_FINISHED.
   */
  async requestCancel(id: string): Promise<Result<OperationDocument, AppError>> {
    const now = new Date();
    const queued = await this.collection.findOneAndUpdate(
      { _id: id, state: 'queued', kindCancellable: true },
      { $set: { state: 'cancelled', cancelRequested: true, updated: now, finished: now }, $inc: { seq: 1 } },
      { returnDocument: 'after' },
    );
    if (queued !== null) {
      this.changed(id);
      return ok(queued);
    }
    const running = await this.collection.findOneAndUpdate(
      { _id: id, state: 'running', kindCancellable: true, cancelRequested: false },
      { $set: { cancelRequested: true, updated: now }, $inc: { seq: 1 } },
      { returnDocument: 'after' },
    );
    if (running !== null) {
      this.changed(id);
      return ok(running);
    }
    const current = await this.collection.findOne({ _id: id });
    if (current === null) return err({ code: 'NOT_FOUND' });
    if (
      current.kindCancellable &&
      (current.state === 'cancelled' || (current.state === 'running' && current.cancelRequested))
    )
      return ok(current);
    return err({ code: 'OPERATION_FINISHED', params: { state: current.state } });
  }

  /** Subscribe to changes of one operation (SSE); returns the unsubscribe function. */
  onChange(id: string, listener: () => void): () => void {
    this.changes.on(id, listener);
    return () => this.changes.off(id, listener);
  }

  private changed(id: string): void {
    this.changes.emit(id);
  }

  /**
   * Conditional terminal write: only from a non-terminal state, so a terminal state never changes (OPS-002).
   * `succeeded` also sets progress to 100 % without a step (#318); `failed` and `cancelled` keep the last progress.
   */
  private async finish(
    id: string,
    state: 'succeeded' | 'failed' | 'cancelled',
    extra: { error?: OperationDocument['error']; resource?: OperationResource | null; result?: unknown } = {},
    job?: JobContext<OperationJobPayload>,
    within?: ClientSession,
  ): Promise<boolean> {
    const now = new Date();
    const write = (collection: Collection<OperationDocument>, session?: ClientSession) =>
      collection.updateOne(
        { _id: id, state: { $in: ['queued', 'running'] } },
        {
          $set: {
            state,
            updated: now,
            finished: now,
            // #318: succeeded says 100 % in the same write as the state (one SSE event); failed and cancelled keep the
            // last progress, which tells where the run stopped.
            ...(state === 'succeeded' ? { progress: SUCCEEDED_PROGRESS } : {}),
            ...(extra.error === undefined ? {} : { error: extra.error }),
            ...(extra.resource === undefined || extra.resource === null ? {} : { resource: extra.resource }),
            ...(extra.result === undefined ? {} : { result: extra.result }),
          },
          $inc: { seq: 1 },
        },
        session === undefined ? {} : { session },
      );
    let modified: number;
    if (job === undefined) {
      modified = (await write(this.collection)).modifiedCount;
    } else if (within !== undefined) {
      // Part of the kind's transaction: nobody is told before it commits (runJob does that).
      await job.fence(within);
      return (await write(job.db.collection<OperationDocument>(OPERATIONS_COLLECTION), within)).modifiedCount === 1;
    } else {
      // Fenced (DEVCR M2): the outcome of an attempt commits only while this worker still holds the job's lease, so a
      // stale attempt (lease lost) never overwrites what the attempt that took over decides.
      const session = job.client.startSession();
      try {
        modified = await session.withTransaction(async () => {
          await job.fence(session);
          return (await write(job.db.collection<OperationDocument>(OPERATIONS_COLLECTION), session)).modifiedCount;
        });
      } finally {
        await session.endSession();
      }
    }
    if (modified === 1) this.changed(id);
    return modified === 1;
  }

  /**
   * An unfinished operation that no attempt will finish (#522): the kind cleans up, then the operation fails. The order
   * matters: a clean-up that throws leaves the operation unfinished, where the periodic check finds it again. Both steps
   * are safe to repeat and to run at once in two processes.
   */
  private async abandon(
    operation: OperationDocument,
    timedOut: boolean,
    pool: { readonly client: MongoClient; readonly db: Db },
  ): Promise<void> {
    const definition = this.kinds.get(operation.kind);
    if (definition === undefined) return; // a kind this process does not run: one that does will end it
    const error = toProblem({ code: timedOut ? 'OPERATION_TIMED_OUT' : 'INTERNAL_ERROR' });
    await definition.onFailed?.({
      operationId: operation._id,
      payload: operation.input,
      error,
      ...pool,
    });
    await this.finish(operation._id, 'failed', { error });
  }

  /** The periodic check: what a dead-letter could not end (its clean-up failed, or the process ended before it). */
  private async cleanUpAbandoned(job: JobContext): Promise<void> {
    const operations = job.db.collection<OperationDocument>(OPERATIONS_COLLECTION);
    for (const { operation, job: dead } of await findAbandoned(job.db, operations)) {
      if (job.signal.aborted) return;
      try {
        // Not `job` itself: the clean-up gets the pool, never this job's lease or payload.
        await this.abandon(operation, timedOut(dead), { client: job.client, db: job.db });
      } catch (e) {
        // One operation's clean-up never holds up the others; a later run tries it again.
        this.logger.error(
          {
            'event.dataset': 'mish.operations',
            'event.action': 'operation-cleanup-failed',
            'mish.operation.id': operation._id,
            'mish.operation.kind': operation.kind,
            err: e,
          },
          'clean-up of a failed operation failed',
        );
      }
    }
  }

  private async runJob(kind: OperationKind, job: JobContext<OperationJobPayload>): Promise<void> {
    const definition = this.kinds.get(kind);
    if (definition === undefined) throw new Error(`operation kind ${kind} is not registered`);
    const id = job.payload.operationId;
    const finished = async () =>
      definition.onFinished?.({ operationId: id, payload: job.payload.input, client: job.client, db: job.db });
    const now = new Date();
    const op = await this.collection.findOneAndUpdate(
      { _id: id, state: { $in: ['queued', 'running'] } },
      [
        {
          $set: {
            state: 'running',
            updated: now,
            seq: { $cond: [{ $eq: ['$state', 'queued'] }, { $add: ['$seq', 1] }, '$seq'] },
          },
        },
      ],
      { returnDocument: 'after' },
    );
    // Already terminal (cancelled while queued, or an earlier run ended it): only its clean-up may be left.
    if (op === null) return finished();
    this.changed(id);
    if (op.cancelRequested) await this.finish(id, 'cancelled');
    else await this.attempt(definition, op, job);
    await finished();
  }

  /** One run of the kind's work: returns once the operation has ended, throws for the queue to retry. */
  private async attempt(
    definition: OperationKindDefinition<unknown>,
    op: OperationDocument,
    job: JobContext<OperationJobPayload>,
  ): Promise<void> {
    const id = op._id;

    const cancel = new AbortController();
    const signal = AbortSignal.any([job.signal, cancel.signal]);
    const requestCancel = () => {
      if (!cancel.signal.aborted) cancel.abort(new OperationCancelledError());
    };
    const stopCancelWatch = op.kindCancellable ? this.watchCancelRequest(id, job.signal, requestCancel) : undefined;

    let ended = false;
    const end = async (
      session: ClientSession,
      state: 'succeeded' | 'failed',
      extra: Parameters<typeof this.finish>[2],
    ) => {
      if (!(await this.finish(id, state, extra, job, session))) throw new Error(`operation ${id} has already ended`);
      ended = true;
    };
    const succeeded = (outcome: OperationOutcome) => ({ resource: outcome.resource ?? null, result: outcome.result });

    try {
      const outcome = await definition.run({
        operationId: id,
        payload: job.payload.input,
        attempt: job.attempt,
        signal,
        client: job.client,
        db: job.db,
        fence: (session) => job.fence(session),
        progress: (percent, step, params) => this.progress(id, percent, step, params),
        succeed: (session, outcome) => end(session, 'succeeded', succeeded(outcome)),
        fail: (session, error) => end(session, 'failed', { error: toProblem(error) }),
      });
      // Success wins only while the operation is still running; a cancel that came too late does not undo finished work.
      const done = outcome === undefined ? {} : isOutcome(outcome) ? succeeded(outcome) : { resource: outcome };
      // Changes nothing when the kind has ended the operation itself.
      await this.finish(id, 'succeeded', done, job);
    } catch (e) {
      if (e instanceof OperationFailedError) {
        await this.finish(id, 'failed', { error: toProblem(e.error) }, job);
        return;
      }
      if (cancel.signal.aborted && !job.signal.aborted) {
        await this.finish(id, 'cancelled', {}, job);
        return;
      }
      throw e; // retried by the queue; dead-letter cleans up and ends the operation as failed (abandon)
    } finally {
      stopCancelWatch?.();
      // The write of `succeed` / `fail` is visible only now; after a rollback this is one needless look.
      if (ended) this.changed(id);
    }
  }

  private watchCancelRequest(id: string, signal: AbortSignal, onRequested: () => void): () => void {
    return watchCancel({
      subscribe: (listener) => this.onChange(id, listener),
      isRequested: async () => {
        const doc = await this.collection.findOne({ _id: id }, { projection: { cancelRequested: 1 } });
        return doc?.cancelRequested === true;
      },
      onRequested,
      onError: (e) =>
        this.logger.warn(
          { 'event.dataset': 'mish.operations', 'mish.operation.id': id, err: e },
          'cancel check failed',
        ),
      pollMs: CANCEL_POLL_MS,
      timeoutMs: CANCEL_CHECK_TIMEOUT_MS,
      signal,
    });
  }

  private async progress(
    id: string,
    percent: number | null,
    step?: string,
    params?: Record<string, unknown>,
  ): Promise<void> {
    if (percent !== null && (!Number.isInteger(percent) || percent < 0 || percent > 100))
      throw new Error(`progress percent must be an integer 0..100, got ${percent}`);
    if (step !== undefined && !STEP.test(step)) throw new Error(`progress step must match ${STEP}, got ${step}`);
    const next: Record<string, unknown> = {
      // OPS-002: percent never decreases; null keeps the last estimate.
      percent:
        percent === null
          ? { $ifNull: ['$progress.percent', null] }
          : { $max: [{ $ifNull: ['$progress.percent', 0] }, percent] },
    };
    if (step !== undefined) next['step'] = step;
    else next['step'] = '$progress.step';
    if (params !== undefined) next['params'] = { $literal: params };
    const r = await this.collection.updateOne({ _id: id, state: 'running' }, [
      { $set: { progress: next, updated: new Date(), seq: { $add: ['$seq', 1] } } },
    ]);
    if (r.modifiedCount === 1) this.changed(id);
  }
}

export type { OperationProgress };
