// Warm-up before the suite (old system mishappfrontend#60): the first sign-in after Keycloak starts compiles its
// theme and can discard the attempt; doing it once here keeps that cost and that retry out of every test. Each test
// user is signed in through the shell and the browser state is kept for the tests (lib/session.ts).
// Then the seed (lib/seed.ts, M2-7): one item of each kind for the routes with a server-made id (`/models/:modelId`,
// example `seed:model`). M2-14 replaces it with the stack's full seed data.
import { test as setup } from '@playwright/test';
import type { TestUser } from '../lib/keycloak';
import { seedStack } from '../lib/seeding';
import { clearBaseline, recordSeedBaseline } from '../lib/seed-guard-io';
import { signInFromShell, stateFile } from '../lib/session';

for (const user of ['alice', 'bart', 'carol', 'dana', 'erik'] as TestUser[]) {
  // Tagged like the tests that need it, so a `-g @stack` run keeps it.
  setup(`sign ${user} in once and keep the session`, { tag: ['@stack'] }, async ({ page, context, browserName }) => {
    await signInFromShell(page, user);
    await context.storageState({ path: stateFile(user, browserName) });
  });
}

// One serial step seeds every kind through the API (lib/seeding.ts): kinds may depend on each other (a chapter needs
// a published model) and each is recorded atomically in its own file.
setup('seed the stack: one item of every kind (seed:<kind>)', { tag: ['@stack'] }, async ({ browserName }) => {
  // The chapter seeds two more models (subchapters 3 and 4) after the model: about a minute more on a loaded runner.
  setup.setTimeout(300_000);
  // #463: this engine's previous baseline goes first, so a seeding that fails leaves none (the guard then skips).
  clearBaseline(browserName);
  const seeded = await seedStack();
  for (const [kind, { id, reused }] of Object.entries(seeded))
    console.info(`[e2e][seed] ${kind} ${id} ${reused ? 'reused' : 'created'}`);
  // The seeded chapter still serves the read-only scenarios (else: create the stack again), and this run's baseline
  // for the teardown seed-guard-<browser> (lib/seed-guard.ts).
  await recordSeedBaseline(browserName);
});
