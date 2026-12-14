// Seeded content of the e2e stack (M2-7, generic for the slices after it): routes whose parameter is a server-made id
// (`/models/:modelId`) list their example as `seed:<kind>`, one serial setup test of the warm-up creates one item of
// each kind through the API (lib/seeding.ts), records each in its own file e2e/.auth/seed-<kind>.json (written
// atomically: a temporary file renamed into place, so no reader ever sees half a file and kinds never overwrite each
// other), and the route list resolves the example from them. M2-14 replaces this with the stack's full seed data
// (docs/runbooks/e2e.md). This module is pure (no Playwright), so the route list and unit tests can load it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const SEED_DIR = path.resolve(import.meta.dirname, '../.auth');
export const seedFile = (kind: SeedKind) => path.join(SEED_DIR, `seed-${kind}.json`);
const PREFIX = 'seed:';

/** Kinds the warm-up knows how to seed; a route example `seed:<kind>` must name one of them. */
/** Order matters: a kind may use the ones before it (the chapter uses the seeded model, the quiz the chapter). */
export const seedKinds = ['model', 'chapter', 'quiz', 'group', 'course'] as const;
/**
 * Kinds seeded on demand, never by the warm-up: `analytics` (AN-10, lib/seed-analytics.ts) and `pv1` (PV-15,
 * lib/seed-pv1.ts) need the synthetic students of the test realm (perf/k6/create-users.sh), which only the exit and
 * load-test stacks have.
 */
export const onDemandSeedKinds = ['analytics', 'pv1'] as const;
export type WarmUpSeedKind = (typeof seedKinds)[number];
export type SeedKind = WarmUpSeedKind | (typeof onDemandSeedKinds)[number];

/** Name of the seeded model (a page title in the sweep, unique among the pages). */
export const SEED_MODEL_NAME = 'Ukázková koule (e2e)';

/**
 * Stand-in id for a route visited without a stack (local release server): only the anonymous visitor sweeps there,
 * and a models page for an anonymous visitor shows the sign-in notice without asking the API. Never used on a stack.
 */
export const NO_STACK_ID = 'bez-stacku';

/** Every seeded kind → id (kinds not seeded are absent). */
export function readSeed(): Partial<Record<SeedKind, string>> {
  const seeded: Partial<Record<SeedKind, string>> = {};
  for (const kind of [...seedKinds, ...onDemandSeedKinds]) {
    const file = seedFile(kind);
    if (existsSync(file)) seeded[kind] = (JSON.parse(readFileSync(file, 'utf8')) as { id: string }).id;
  }
  return seeded;
}

/** Records the seeded id of one kind atomically (temporary file + rename). */
export function writeSeed(kind: SeedKind, id: string): void {
  mkdirSync(SEED_DIR, { recursive: true });
  const temporary = `${seedFile(kind)}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ id }, null, 2)}\n`);
  renameSync(temporary, seedFile(kind));
}

export const isSeedExample = (example: string | undefined): example is `seed:${string}` =>
  example?.startsWith(PREFIX) ?? false;

/**
 * The concrete value of a route example. `seed:<kind>` on a stack: the seeded id. Missing there means the warm-up did
 * not seed: inside a test worker (after the warm-up ran) that is an error, never a silent dummy; the runner's own
 * collection pass, which loads the files before the warm-up, gets an id that cannot exist, so a sweep that somehow
 * ran with it would fail on the 404 page. Without a stack: NO_STACK_ID.
 */
export function resolveExample(example: string, stack = !!process.env['BASE_URL']): string {
  if (!isSeedExample(example)) return example;
  const kind = example.slice(PREFIX.length) as SeedKind;
  if (!(seedKinds as readonly string[]).includes(kind))
    throw new Error(`unknown seed kind in route example ${example}`);
  if (!stack) return NO_STACK_ID;
  const id = readSeed()[kind];
  if (id) return id;
  if (process.env['TEST_WORKER_INDEX'] !== undefined)
    throw new Error(`no seeded ${kind} in ${seedFile(kind)}: the warm-up project must run first (it seeds the stack)`);
  return `chybi-seed-${kind}`;
}
