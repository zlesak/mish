import type { Db } from 'mongodb';
import { LEARNING_EVENT_TYPE, purgeOutbox } from '@mish/service-kit';
import { preferencesOf } from './preferences';
import { STATEMENTS_COLLECTION } from './statements';

export interface ErasureCounts {
  readonly outbox: number;
  readonly statements: number;
  readonly preferences: number;
}

/**
 * Erases one learner from analytics (ADR 0008 R73, AN-004): the learning events still in the outbox (pending, published
 * or dead), then the statements, then the preferences. In this order a delivery racing the erasure is covered: it either
 * finds its outbox entry gone and writes nothing, or it holds the entry, the purge waits for it, and the statements are
 * deleted after it committed (LearningRecordedConsumer). Monthly rollups have no pseudonym and stay (k ≥ 5, not personal).
 * Idempotent: a repeated erasure removes nothing more.
 */
export async function eraseLearner(db: Db, k: string): Promise<ErasureCounts> {
  const outbox = await purgeOutbox(db, { type: LEARNING_EVENT_TYPE, data: { k } });
  const statements = (await db.collection(STATEMENTS_COLLECTION).deleteMany({ k })).deletedCount;
  const preferences = (await preferencesOf(db).deleteMany({ _id: k })).deletedCount;
  return { outbox, statements, preferences };
}
