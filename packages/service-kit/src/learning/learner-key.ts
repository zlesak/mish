import { createHmac } from 'node:crypto';

/**
 * The pseudonym of a learner in learning analytics (ADR 0008 R73, AN-001): HMAC-SHA-256 of the token's `sub` under the
 * server secret ANALYTICS_LEARNER_KEY, truncated to 128 bits and written as base64url (22 characters). Deterministic,
 * so the student's own view and the erasure (#110) find the records without a table of pseudonyms; without the key it
 * cannot be turned back into `sub`. The `sub` itself is never stored next to it (not in `analytics_*`, not in the
 * outbox). Rotating the key starts a new series (runbook); old records expire with the retention.
 */
export function learnerKey(sub: string, key: string): string {
  if (sub === '') throw new Error('learnerKey needs a subject');
  if (key === '') throw new Error('learnerKey needs a key');
  return createHmac('sha256', key).update(sub, 'utf8').digest().subarray(0, 16).toString('base64url');
}

/** The shape of a learner key: 22 base64url characters (128 bits). */
export const LEARNER_KEY_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/**
 * Stands in for ANALYTICS_LEARNER_KEY outside production, so tests and the dev server start without one; never accepted
 * with NODE_ENV=production (config.ts), like the development GROUP_CODE_KEY.
 */
export const DEV_ANALYTICS_LEARNER_KEY = 'mish-dev-only-analytics-learner-key-not-for-production';
