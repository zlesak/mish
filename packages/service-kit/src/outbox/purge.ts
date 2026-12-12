import type { ClientSession, Db } from 'mongodb';
import { OUTBOX_COLLECTION, type OutboxDocument } from '../events/events';

/** Which outbox entries to remove: one event type and equality on fields of its data (never an empty filter). */
export interface OutboxPurgeFilter {
  readonly type: string;
  readonly data: Readonly<Record<string, string>>;
}

const FIELD = /^[A-Za-z][A-Za-z0-9]*$/;

/**
 * Removes outbox entries of one type whose data match, in any state: pending, published (kept 7 days by TTL) and dead
 * (kept OUTBOX_DEAD_RETENTION_DAYS after the dead-letter by TTL, #317). The erasure of learning analytics uses it, since `LearningEventRecorded` is the
 * one type allowed to carry a pseudonym in the outbox (ADR 0008 R72, AN-004). Returns how many were removed.
 */
export async function purgeOutbox(
  db: Db,
  filter: OutboxPurgeFilter,
  options: { readonly session?: ClientSession } = {},
): Promise<number> {
  const entries = Object.entries(filter.data);
  if (filter.type === '' || entries.length === 0)
    throw new Error('purgeOutbox needs a type and at least one data field');
  const query: Record<string, string> = { 'envelope.type': filter.type };
  for (const [field, value] of entries) {
    if (!FIELD.test(field)) throw new Error('purgeOutbox: a data field is a plain name');
    if (typeof value !== 'string' || value === '') throw new Error('purgeOutbox: a value is a non-empty string');
    query[`envelope.data.${field}`] = value;
  }
  const res = await db
    .collection<OutboxDocument>(OUTBOX_COLLECTION)
    .deleteMany(query, options.session === undefined ? {} : { session: options.session });
  return res.deletedCount;
}

/**
 * Called by a consumer inside its delivery transaction: writes to the event's own outbox entry and tells whether it is
 * still there. A purge that committed first makes it false (the consumer then writes nothing); a purge running at the
 * same time conflicts on the entry and waits for the delivery, after which the eraser removes what the delivery wrote.
 * So an erasure racing a delivery never leaves the delivered record behind.
 */
export async function holdOutboxEntry(db: Db, eventId: string, session: ClientSession): Promise<boolean> {
  const res = await db
    .collection<OutboxDocument>(OUTBOX_COLLECTION)
    .updateOne({ _id: eventId }, { $inc: { holds: 1 } } as never, { session });
  return res.matchedCount === 1;
}
