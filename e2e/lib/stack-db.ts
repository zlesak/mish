// Read-only look into the database of the compose stack for the exit of the analytics phase (AN-10, exit-an.feature):
// what the API never shows by design (R73) – that `analytics_statements` and the outbox carry only the pseudonym – can
// only be checked where it is stored. Runs `mongosh` inside the stack's mongo container (`docker exec`, the container's
// own application credentials, nothing on this command line) and reads one JSON value back. Exit runs only (they run on
// the machine that hosts the stack); the ordinary suite and CI never call it. One write, `backdateAreaPicks` (PV-9): the
// heatmap counts only picks stored before today's midnight, and a test cannot wait for tomorrow.
//
//   COMPOSE_PROJECT_NAME   default mishv1-e2e (e2e/scripts/stack.sh)
//   ENV_FILE               default e2e/.stack/stack.env: ANALYTICS_LEARNER_KEY of the stack, to compute a pseudonym
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const container = () => `${process.env['COMPOSE_PROJECT_NAME'] ?? 'mishv1-e2e'}-mongo-1`;

/**
 * Evaluates `script` (mongosh JavaScript whose last expression is the value) in the stack's database and returns the
 * value. The script is passed as a positional argument of `sh -c`, never interpolated into the shell command.
 */
export function mongoEval<T>(script: string): T {
  const out = execFileSync(
    'docker',
    [
      'exec',
      container(),
      'sh',
      '-c',
      'mongosh --quiet "mongodb://$MONGO_APP_USER:$MONGO_APP_PASSWORD@localhost:27017/$MONGO_DB?authSource=$MONGO_DB&directConnection=true" --eval "EJSON.stringify((() => { $1 })(), { relaxed: true })"',
      'sh',
      script,
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(out.trim().split('\n').pop()!) as T;
}

/** The stack's ANALYTICS_LEARNER_KEY (last assignment in its env file). */
function learnerSecret(): string {
  const file = process.env['ENV_FILE'] ?? path.resolve(import.meta.dirname, '../.stack/stack.env');
  const line = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('ANALYTICS_LEARNER_KEY='))
    .pop();
  const key = line?.slice('ANALYTICS_LEARNER_KEY='.length).trim();
  if (!key) throw new Error(`no ANALYTICS_LEARNER_KEY in ${file}`);
  return key;
}

/** The pseudonym the server gives `sub` (packages/service-kit learnerKey: HMAC-SHA-256, 128 bits, base64url). */
export function pseudonymOf(sub: string): string {
  return createHmac('sha256', learnerSecret()).update(sub, 'utf8').digest().subarray(0, 16).toString('base64url');
}

/** `sub` of a JWT (no verification: the token came from the stack's own Keycloak). */
export function subjectOf(token: string): string {
  const { sub } = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as { sub?: string };
  if (!sub) throw new Error('the token has no sub');
  return sub;
}

/**
 * Moves the area picks of one model (`area-select`, `o.t: model-area`) two days back in `stored` and `ts`: stands in for
 * the passing of the heatmap's daily cut-off (PV-9 round 3, midnight Europe/Prague). Only the heatmap e2e's own fresh
 * model, so nothing else in the stack changes. Returns how many records moved.
 */
export function backdateAreaPicks(modelId: string): number {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(modelId)) throw new Error(`bad model id ${modelId}`);
  return mongoEval<number>(
    `const back = new Date(Date.now() - 2 * 86400000); ` +
      `return db.analytics_statements.updateMany({ 'o.t': 'model-area', 'o.p': '${modelId}' }, ` +
      `{ $set: { stored: back, ts: back } }).modifiedCount;`,
  );
}
