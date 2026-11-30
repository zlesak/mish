import { defineConfig } from 'vitest/config';

// Unit tests of the suite's own logic (header rules, route discovery, p75) and of the stack's seed data (scripts/seed,
// M2-14: no package of its own; its files and the API it calls are the e2e suite's world); the browser specs are
// Playwright's.
export default defineConfig({ test: { include: ['lib/**/*.test.ts', '../scripts/seed/**/*.test.ts'] } });
