import { defineConfig } from 'vitest/config';

// fixture.test.ts builds small Module Federation remotes with Rsbuild (a few seconds each).
export default defineConfig({
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 120_000 },
});
