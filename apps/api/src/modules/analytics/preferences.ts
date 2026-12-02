import type { Db } from 'mongodb';
import { PREFERENCES_COLLECTION } from './statements';

/**
 * A learner's choices about analytics (ADR 0008 R74): the objection (GDPR art. 21) keyed by the pseudonym, not kept in
 * `users`, so it travels with the analytics data and is erased with it. Storage only; the API and its enforcement in the
 * ingest and the aggregations come with AN-7/AN-8.
 */
export interface PreferencesDocument {
  /** learnerKey */
  _id: string;
  objection: boolean;
  updated: Date;
}

export const preferencesOf = (db: Db) => db.collection<PreferencesDocument>(PREFERENCES_COLLECTION);
