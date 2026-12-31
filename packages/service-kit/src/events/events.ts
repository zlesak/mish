import { randomUUID } from 'node:crypto';
import type { ClientSession, Db, MongoClient } from 'mongodb';
import { z } from 'zod';
import { currentContext } from '../logging/context';
import type { EventCatalog, EventContract } from './contracts';

/**
 * AS-03: every domain event travels in one envelope. `version` is the version of the event's schema (not of the
 * aggregate), so the shape can change compatibly; after v1 the outbox is redirected to Kafka (#16) without touching the
 * producers. The data carry ids, never user-written content (T-B3-06, AUD-003).
 */
export interface EventEnvelope<T = unknown> {
  readonly eventId: string;
  /** PascalCase past tense, e.g. `ModelProcessed`. */
  readonly type: string;
  readonly version: number;
  readonly occurredAt: Date;
  /** The request (or job) that caused the event: X-Request-Id / trace.id (AUD-006). */
  readonly correlationId: string;
  readonly aggregate: { readonly type: string; readonly id: string };
  readonly data: T;
}

export const eventInputSchema = z.strictObject({
  type: z.string().regex(/^[A-Z][A-Za-z0-9]+$/, 'PascalCase event type, e.g. ModelProcessed'),
  version: z.number().int().min(1),
  aggregate: z.strictObject({ type: z.string().min(1), id: z.string().min(1) }),
  data: z.unknown(),
});

export interface DomainEventInput<T = unknown> {
  readonly type: string;
  readonly version: number;
  readonly aggregate: { readonly type: string; readonly id: string };
  readonly data: T;
  /** Defaults to the current request's correlation id (or a fresh one outside a request). */
  readonly correlationId?: string;
}

/** What `publish` takes: once the application declares its EventCatalog, only an event of it, in its exact shape. */
export type EventInput<T = unknown> = [keyof EventCatalog] extends [never]
  ? DomainEventInput<T>
  : {
      [K in keyof EventCatalog]: EventCatalog[K] extends EventContract
        ? DomainEventInput<z.input<EventCatalog[K]['data']>> & {
            readonly type: K;
            readonly version: EventCatalog[K]['version'];
          }
        : never;
    }[keyof EventCatalog];

/** Collection of the transactional outbox. Prefixed `kit_`: it belongs to the kit, not to a module (AR-02). */
export const OUTBOX_COLLECTION = 'kit_outbox';

export type OutboxStatus = 'pending' | 'published' | 'dead';

export interface OutboxDocument {
  _id: string;
  envelope: EventEnvelope;
  status: OutboxStatus;
  /** Delivery attempts so far (a consumer threw). */
  attempts: number;
  /** Not before this instant (backoff after a failed delivery). */
  availableAt: Date;
  /** A relay holds the event until then; after it a crashed relay's event is taken over. */
  leaseUntil: Date | null;
  leaseOwner: string | null;
  createdAt: Date;
  publishedAt?: Date;
  /** When it was dead-lettered; a TTL index over dead entries deletes it OUTBOX_DEAD_RETENTION_DAYS later (#317). */
  deadAt?: Date;
  lastError?: string;
}

export class OutsideTransactionError extends Error {
  constructor() {
    super('domain events must be published inside the transaction that writes the data (AS-03)');
    this.name = 'OutsideTransactionError';
  }
}

/**
 * Writes domain events to the outbox in the caller's transaction (AS-03, T-B3-04): the event exists if and only if the
 * data change committed. A call without an active transaction is refused, since that is exactly the bug the outbox is
 * there to prevent (data written, event lost, or the other way round).
 */
export class DomainEventPublisher {
  constructor(private readonly db: Db) {}

  async publish<T = unknown>(session: ClientSession, input: EventInput<T>): Promise<EventEnvelope<T>> {
    if (!session.inTransaction()) throw new OutsideTransactionError();
    const parsed = eventInputSchema.parse({
      type: input.type,
      version: input.version,
      aggregate: input.aggregate,
      data: input.data,
    });
    const now = new Date();
    const envelope: EventEnvelope<T> = {
      eventId: randomUUID(),
      type: parsed.type,
      version: parsed.version,
      occurredAt: now,
      correlationId: input.correlationId ?? currentContext()?.traceId ?? randomUUID(),
      aggregate: { type: parsed.aggregate.type, id: parsed.aggregate.id },
      data: input.data as T,
    };
    // Through the session's own client (same database): a job handler's transaction runs on the worker's pool
    // (KIT_WORKER_MONGO, bulkhead), and the driver refuses a session of another client (AN-3, the attempt close job).
    // `ClientSession.client` is set by the driver on every session but typed internal in mongodb 7; without it (a future
    // driver) the publisher's own Db is used as before, and the two-client test in outbox.test.ts fails loudly.
    // Duck-typed, not instanceof: two copies of the driver in one process must not silently fall back.
    const own = (session as unknown as { readonly client?: Pick<MongoClient, 'db'> }).client;
    const db = typeof own?.db === 'function' ? own.db(this.db.databaseName) : this.db;
    await db.collection<OutboxDocument>(OUTBOX_COLLECTION).insertOne(
      {
        _id: envelope.eventId,
        envelope,
        status: 'pending',
        attempts: 0,
        availableAt: now,
        leaseUntil: null,
        leaseOwner: null,
        createdAt: now,
      },
      { session },
    );
    return envelope;
  }
}
