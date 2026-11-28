import { defineConfig } from 'vitest/config';

// Unit tests of the suite's own logic (header rules, route discovery, p75); the browser specs are Playwright's.
export default defineConfig({ test: { include: ['lib/**/*.test.ts'] } });
