// A year of synthetic learning history for the k6 students (AN-10, AN-8 note for the load test): `GET /api/analytics/me/data`
// groups a learner's whole stored history (index `k_ts`), so its latency under load is only meaningful with a realistic
// volume per learner. Writes Extended JSON lines of `analytics_statements` to stdout for mongoimport
// (perf/k6/seed-learning-volume.sh pipes it into the stack's mongo container).
//
//   node perf/k6/learning-volume.ts --subs subs.txt --key-env ENV_FILE --content content.json --per-learner 3000
//
// Test stacks only. The pseudonym is computed here exactly as the server does (HMAC-SHA-256 of the subject with the
// stack's ANALYTICS_LEARNER_KEY, 128 bits, base64url); the subjects of the k6 students come from the stack's Keycloak.
// Nothing is printed except the statements; the key never leaves this process.
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { volumeStatements } from './lib/learning-plan.js';

export const learnerKeyOf = (sub: string, key: string) =>
  createHmac('sha256', key).update(sub, 'utf8').digest().subarray(0, 16).toString('base64url');

/** The value of `name` in a dotenv file (last assignment wins, no quotes). */
export function envValue(text: string, name: string): string | null {
  let value: string | null = null;
  for (const line of text.split('\n')) {
    const match = new RegExp(`^${name}=(.*)$`).exec(line.trim());
    if (match) value = match[1]!.trim();
  }
  return value;
}

/** Extended JSON v2 of one statement (dates as {$date}). */
export const toEjson = (doc: Record<string, unknown>) =>
  JSON.stringify(doc, (_key, value: unknown) => value, 0).replace(
    /"(ts|stored)":"([^"]+)"/g,
    (_m, field: string, iso: string) => `"${field}":{"$date":"${iso}"}`,
  );

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      subs: { type: 'string' },
      'key-env': { type: 'string' },
      content: { type: 'string' },
      'per-learner': { type: 'string', default: '3000' },
    },
  });
  if (!values.subs || !values['key-env'] || !values.content)
    throw new Error('--subs, --key-env and --content are required');
  const key = envValue(readFileSync(values['key-env'], 'utf8'), 'ANALYTICS_LEARNER_KEY');
  if (!key) throw new Error(`no ANALYTICS_LEARNER_KEY in ${values['key-env']}`);
  const content = JSON.parse(readFileSync(values.content, 'utf8')) as {
    chapterId: string;
    subchapterIds: string[];
    modelId: string;
    modelVersion: number;
    release: string;
  };
  const subs = readFileSync(values.subs, 'utf8')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const now = new Date();
  const perLearner = Number(values['per-learner']);
  subs.forEach((sub, i) => {
    const docs = volumeStatements(learnerKeyOf(sub, key), content, perLearner, {
      now,
      seed: i + 1,
      release: content.release,
    });
    process.stdout.write(`${docs.map((d) => toEjson(d)).join('\n')}\n`);
  });
}
