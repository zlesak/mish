import { defineConfig } from 'vitest/config';
import { ciTimeouts } from '../vitest.ci.js';

// Unit tests of the suite's own logic (header rules, route discovery, p75) and of the stack's seed data (scripts/seed,
// M2-14: no package of its own; its files and the API it calls are the e2e suite's world) and of the k6 helpers
// (perf/k6/lib, M3-11); the browser specs are
// Playwright's.
export default defineConfig({
  test: ciTimeouts({ include: ['lib/**/*.test.ts', '../scripts/seed/**/*.test.ts', '../perf/k6/**/*.test.ts'] }),
});
