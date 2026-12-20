// Read-only look into the database of the compose stack for the exit of the analytics phase (AN-10, exit-an.feature):
// what the API never shows by design (R73) – that `analytics_statements` and the outbox carry only the pseudonym – can
// only be checked where it is stored. Runs `mongosh` inside the stack's mongo container (`docker exec`, the container's
// own application credentials, nothing on this command line) and reads one JSON value back. Exit runs only (they run on
// the machine that hosts the stack); the ordinary suite and CI never call it. Two writes, `backdateAreaPicks` (PV-9): the
// heatmap counts only picks stored before today's midnight, and a test cannot wait for tomorrow; and `backdateLearners`
// for the docs dataset of the guide screenshots (#488, scripts/seed/docs-seed.ts), for the same reason.
//
// Which stack: COMPOSE_PROJECT_NAME, STATE_DIR and ENV_FILE as for e2e/scripts/stack.sh (lib/stack-env.ts), so the
// second Docker slot reads its own containers and its own ANALYTICS_LEARNER_KEY (to compute a pseudonym), never the
// default slot's.
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
// With its extension: the docs dataset (scripts/seed/docs-seed.ts) loads this file in plain Node too.
import { stackContainer, stackEnvFile } from './stack-env.ts';

/**
 * Evaluates `script` (mongosh JavaScript whose last expression is the value) in the stack's database and returns the
 * value. The script is passed as a positional argument of `sh -c`, never interpolated into the shell command.
 */
export function mongoEval<T>(script: string): T {
  const out = execFileSync(
    'docker',
    [
      'exec',
      stackContainer('mongo'),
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
  const file = stackEnvFile();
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

/** A pseudonym as pseudonymOf makes it (base64url of 16 bytes). */
const PSEUDONYM = /^[A-Za-z0-9_-]{22}$/;

/** The most days `backdateLearners` moves a learner's records back. */
export const BACKDATE_MAX_DAYS = 30;

/**
 * The mongosh script of `backdateLearners` (pure, so lib/stack-db.test.ts runs it against a fake `db`): checks every
 * learner first (a pseudonym as pseudonymOf makes it, whole days 1..BACKDATE_MAX_DAYS) and moves only records stored in
 * the last day.
 */
export function backdateLearnersScript(learners: readonly { pseudonym: string; days: number }[]): string {
  for (const { pseudonym, days } of learners)
    if (!PSEUDONYM.test(pseudonym) || !Number.isInteger(days) || days < 1 || days > BACKDATE_MAX_DAYS)
      throw new Error(`bad backdate ${pseudonym} by ${days} days`);
  const shifts = JSON.stringify(learners.map((l) => [l.pseudonym, l.days]));
  return (
    `const since = new Date(Date.now() - 86400000); let moved = 0; ` +
    `for (const [k, days] of ${shifts}) { ` +
    `const back = (field) => ({ $dateSubtract: { startDate: field, unit: 'day', amount: days } }); ` +
    `moved += db.analytics_statements.updateMany({ k, stored: { $gte: since } }, ` +
    `[{ $set: { stored: back('$stored'), ts: back('$ts') } }]).modifiedCount; } ` +
    `return moved;`
  );
}

/**
 * The docs dataset (#488): moves every learning record of each learner stored in the last day back by that learner's
 * `days`, `stored` and `ts` alike, so the order of one learner's records stays (reading before the attempt, AN-029)
 * and the heatmap's daily cut-off has passed. Records older than a day are left alone, so a second run moves only what
 * it added (the run is idempotent). Returns how many records moved.
 */
export function backdateLearners(learners: readonly { pseudonym: string; days: number }[]): number {
  return mongoEval<number>(backdateLearnersScript(learners));
}
