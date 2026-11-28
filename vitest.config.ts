import { defineConfig } from 'vitest/config';

// Vitest workspace (R4): `pnpm exec vitest` at the root runs every project in one process (handy in an IDE).
// CI runs the same tests per package through Turborepo (`turbo run test`), so caching and --affected apply.
export default defineConfig({
  test: {
    projects: [
      'apps/*/vitest.config.{ts,mts}',
      'packages/*/vitest.config.{ts,mts}',
      'tools/*/vitest.config.{ts,mts}',
      'e2e/vitest.config.ts',
    ],
  },
});
