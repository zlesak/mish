// Warm-up before the suite (old system mishappfrontend#60): the first sign-in after Keycloak starts compiles its
// theme and can discard the attempt; doing it once here keeps that cost and that retry out of every test. Each test
// user is signed in through the shell and the browser state is kept for the tests (lib/session.ts).
import { test as setup } from '@playwright/test';
import type { TestUser } from '../lib/keycloak';
import { signInFromShell, stateFile } from '../lib/session';

for (const user of ['alice', 'bart'] as TestUser[]) {
  // Tagged like the tests that need it, so a `-g @stack` run keeps it.
  setup(`sign ${user} in once and keep the session`, { tag: ['@stack'] }, async ({ page, context, browserName }) => {
    await signInFromShell(page, user);
    await context.storageState({ path: stateFile(user, browserName) });
  });
}
