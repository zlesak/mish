import { randomUUID } from 'node:crypto';
import { MongoServerError, type ClientSession, type Db, type MongoClient } from 'mongodb';
import type { Logger } from '../logging/logger';
import { requestContext } from '../logging/context';
import { OUTBOX_COLLECTION, type EventEnvelope, type OutboxDocument } from '../events/events';

/**
 * A consumer of domain events inside the monolith (ADR 0001: in-process consumers between modules). `name` is stable:
 * it is the deduplication key together with eventId (AS-04), so renaming a consumer re-delivers old events to it.
 */
export interface EventConsumer {
  readonly name: string;
  /** Event types it wants; `*` = all. */
  readonly types: readonly string[];
  /**
   * Runs in a transaction together with the deduplication record: write through `session` and the effect and the
   * "processed" mark commit together, so a redelivered event (relay crash, lease takeover) is skipped, never applied
   * twice. Effects outside Mongo must be idempotent on their own.
   */
  handle(event: EventEnvelope, session: ClientSession): Promise<void>;
}

/** Processed (consumer, eventId) pairs. */
export const CONSUMED_COLLECTION = 'kit_consumed';

interface ConsumedDocument {
  _id: string;
  consumer: string;
  eventId: string;
  at: Date;
}

export interface OutboxRelayOptions {
  /** How long a relay holds a claimed event before another may take it over (crash recovery). */
  readonly leaseMs?: number;
  /** Idle wait between polls. */
  readonly pollMs?: number;
  /** Failed deliveries before the event is dead-lettered. */
  readonly maxAttempts?: number;
  /** Backoff after the n-th failure: base · 2^(n-1), capped. */
  readonly backoffBaseMs?: number;
  readonly backoffMaxMs?: number;
  /** Identifies this relay in leases (tests run two). */
  readonly owner?: string;
}

/** Published outbox entries are deleted after this (TTL index, T-B3-06). */
export const OUTBOX_RETENTION_S = 7 * 24 * 3600;
/** Dedup records outlive any possible redelivery of an event (the outbox entry is gone after OUTBOX_RETENTION_S). */
export const CONSUMED_RETENTION_S = 30 * 24 * 3600;

export function isDuplicateKey(e: unknown): boolean {
  return e instanceof MongoServerError && e.code === 11000;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

/**
 * The in-process relay of the transactional outbox (ADR 0001, AS-03): takes pending events in order, delivers each to
 * the interested consumers, then marks it published. Delivery is at least once (a crash between a consumer's commit
 * and the "published" mark redelivers); each consumer is exactly-once in effect because its work and the dedup record
 * commit in one transaction (AS-04, T-B3-04). A consumer that keeps failing dead-letters the event after maxAttempts
 * with an error log line for the alert (#96).
 *
 * No ordering guarantee, not even per aggregate: an event waiting for its retry (backoff) is overtaken by later ones, so
 * consumers must be order-independent or compare versions. Consumers run on the request pool (KIT_MONGO); they should be
 * light and hand heavy work to the job queue (separate pool).
 */
export class OutboxRelay {
  private readonly consumers: EventConsumer[] = [];
  private readonly leaseMs: number;
  private readonly pollMs: number;
  private readonly maxAttempts: number;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  readonly owner: string;
  private loop: Promise<void> | undefined;
  private stopping: AbortController | undefined;

  constructor(
    private readonly client: MongoClient,
    private readonly db: Db,
    private readonly logger: Logger,
    options: OutboxRelayOptions = {},
  ) {
    this.leaseMs = options.leaseMs ?? 30_000;
    this.pollMs = options.pollMs ?? 500;
    this.maxAttempts = options.maxAttempts ?? 8;
    this.backoffBaseMs = options.backoffBaseMs ?? 1_000;
    this.backoffMaxMs = options.backoffMaxMs ?? 5 * 60_000;
    this.owner = options.owner ?? `relay-${randomUUID()}`;
  }

  register(consumer: EventConsumer): void {
    if (this.consumers.some((c) => c.name === consumer.name))
      throw new Error(`event consumer ${consumer.name} registered twice`);
    this.consumers.push(consumer);
  }

  async ensureIndexes(): Promise<void> {
    const outbox = this.db.collection<OutboxDocument>(OUTBOX_COLLECTION);
    await outbox.createIndex({ status: 1, availableAt: 1, createdAt: 1 });
    await outbox.createIndex({ publishedAt: 1 }, { expireAfterSeconds: OUTBOX_RETENTION_S });
    await this.db
      .collection<ConsumedDocument>(CONSUMED_COLLECTION)
      .createIndex({ at: 1 }, { expireAfterSeconds: CONSUMED_RETENTION_S });
  }

  /** Delivers at most one event; false when nothing was due. */
  async runOnce(): Promise<boolean> {
    const now = new Date();
    const claimed = await this.db.collection<OutboxDocument>(OUTBOX_COLLECTION).findOneAndUpdate(
      {
        status: 'pending',
        availableAt: { $lte: now },
        $or: [{ leaseUntil: null }, { leaseUntil: { $lt: now } }],
      },
      { $set: { leaseUntil: new Date(now.getTime() + this.leaseMs), leaseOwner: this.owner } },
      { sort: { availableAt: 1, createdAt: 1 }, returnDocument: 'after' },
    );
    if (claimed === null) return false;
    await requestContext.run({ traceId: claimed.envelope.correlationId }, () => this.deliver(claimed));
    return true;
  }

  /** Runs until nothing is due (tests and shutdown). */
  async drain(): Promise<number> {
    let n = 0;
    while (await this.runOnce()) n++;
    return n;
  }

  start(): void {
    if (this.loop !== undefined) return;
    const stopping = new AbortController();
    this.stopping = stopping;
    this.loop = (async () => {
      while (!stopping.signal.aborted) {
        let worked = false;
        try {
          worked = await this.runOnce();
        } catch (e) {
          this.logger.warn({ 'event.dataset': 'mish.outbox', err: e }, 'outbox relay poll failed');
        }
        if (!worked) await sleep(this.pollMs, stopping.signal);
      }
    })();
  }

  async stop(): Promise<void> {
    this.stopping?.abort();
    await this.loop;
    this.loop = undefined;
  }

  private async deliver(doc: OutboxDocument): Promise<void> {
    const event = doc.envelope;
    const outbox = this.db.collection<OutboxDocument>(OUTBOX_COLLECTION);
    const mine = { _id: doc._id, leaseOwner: this.owner };
    try {
      for (const consumer of this.consumers) {
        if (!consumer.types.includes('*') && !consumer.types.includes(event.type)) continue;
        await this.deliverTo(consumer, event);
      }
    } catch (e) {
      const attempts = doc.attempts + 1;
      const message = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      if (attempts >= this.maxAttempts) {
        await outbox.updateOne(mine, {
          $set: { status: 'dead', attempts, lastError: message, leaseUntil: null, leaseOwner: null },
        });
        this.logger.error(
          {
            'event.dataset': 'mish.outbox',
            'event.action': 'dead-letter',
            'mish.event.id': event.eventId,
            'mish.event.type': event.type,
            'mish.attempts': attempts,
            'error.message': message,
          },
          'domain event dead-lettered',
        );
        return;
      }
      const delay = Math.min(this.backoffMaxMs, this.backoffBaseMs * 2 ** (attempts - 1));
      await outbox.updateOne(mine, {
        $set: {
          attempts,
          lastError: message,
          availableAt: new Date(Date.now() + delay),
          leaseUntil: null,
          leaseOwner: null,
        },
      });
      this.logger.warn(
        { 'event.dataset': 'mish.outbox', 'mish.event.id': event.eventId, 'mish.attempts': attempts, err: e },
        'domain event delivery failed; will retry',
      );
      return;
    }
    await outbox.updateOne(mine, {
      $set: { status: 'published', publishedAt: new Date(), leaseUntil: null, leaseOwner: null },
    });
  }

  /** One consumer, one transaction: dedup record + the consumer's writes, or nothing. */
  private async deliverTo(consumer: EventConsumer, event: EventEnvelope): Promise<void> {
    const consumed = this.db.collection<ConsumedDocument>(CONSUMED_COLLECTION);
    const id = `${consumer.name}:${event.eventId}`;
    const session = this.client.startSession();
    try {
      await session.withTransaction(async () => {
        // The only dedup: the record read in the transaction's snapshot. A concurrent delivery of the same pair (lease
        // takeover) collides as a WriteConflict, which withTransaction retries, and the retry sees the record. Every
        // other error, a duplicate key from the consumer's own writes included, is a failed delivery: retry, then
        // dead-letter (DEVCR M3). Never treat an error as "already processed".
        if ((await consumed.findOne({ _id: id }, { session })) !== null) return;
        await consumed.insertOne(
          { _id: id, consumer: consumer.name, eventId: event.eventId, at: new Date() },
          { session },
        );
        await consumer.handle(event, session);
      });
    } finally {
      await session.endSession();
    }
  }
}
