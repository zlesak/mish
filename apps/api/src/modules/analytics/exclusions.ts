import type { Db } from 'mongodb';
import { preferencesOf } from './preferences';

/** Upper bound of the pseudonyms read at once; a pilot has nowhere near it (an objection is a rare choice). */
const MAX_OBJECTORS = 50_000;

/**
 * The learners an aggregation leaves out entirely (ADR 0008 R74, AN-052): those with an objection (art. 21 GDPR). All
 * their records are skipped, not only the new ones, until they take the objection back. Read per request (the list is
 * short and the preference may have changed a second ago); handed to the `$match` as `$nin`.
 */
export async function objectors(db: Db, max = MAX_OBJECTORS): Promise<string[]> {
  const rows = await preferencesOf(db)
    .find({ objection: true }, { projection: { _id: 1 } })
    .limit(max + 1)
    .toArray();
  // Fail closed: a list cut at the cap would let the objectors beyond it back into the aggregates. The request fails
  // (500) instead; the cap is a pilot-size assumption, and a bigger list needs a different exclusion (a join, not $nin).
  if (rows.length > max) throw new Error(`more than ${max} objectors: the exclusion list would be incomplete`);
  return rows.map((r) => r._id);
}
