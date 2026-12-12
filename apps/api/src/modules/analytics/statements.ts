import type { ClientSession, Db } from 'mongodb';
import type { LearningEventData, LearningStatement } from '@mish/service-kit';

/**
 * Collections of the `analytics` module (AR-02: the module name is the prefix; ADR 0008 R70). Raw statements expire
 * after ANALYTICS_RAW_RETENTION_DAYS by a TTL index on `ts` (migration 20261203000000, AN-003); changing the retention
 * is a new migration that drops and re-creates the index (not `collMod`: migrations run as the readWrite app user),
 * runbook. The rollups carry no pseudonym and stay (R73, until #110 decides).
 */
export const STATEMENTS_COLLECTION = 'analytics_statements';
export const PREFERENCES_COLLECTION = 'analytics_preferences';
export const ROLLUPS_COLLECTION = 'analytics_rollups';

/**
 * R73: raw records for 13 months (one academic year plus the exam period and a margin). Written out as "13 měsíců" in
 * the public Info text (`info.analyticsText`, apps/shell InfoPage): change it there too.
 */
export const ANALYTICS_RAW_RETENTION_DAYS = 395;
export const ANALYTICS_RAW_RETENTION_S = ANALYTICS_RAW_RETENTION_DAYS * 24 * 3600;

/**
 * Stores one statement under its statementId. A statement that is already there stays as it was (`$setOnInsert`), so a
 * second delivery of the same event, or a replay, changes nothing and never fails (AN-005). Returns whether it was new.
 */
export async function storeStatement(
  db: Db,
  statementId: string,
  data: LearningEventData,
  session?: ClientSession,
): Promise<boolean> {
  const doc: LearningStatement = { ...data, _id: statementId, stored: new Date() };
  const res = await db
    .collection<LearningStatement>(STATEMENTS_COLLECTION)
    .updateOne({ _id: statementId }, { $setOnInsert: doc }, { upsert: true, ...(session ? { session } : {}) });
  return res.upsertedCount === 1;
}
