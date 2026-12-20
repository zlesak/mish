import { defineConfig } from 'vitest/config';

// The tests create throwaway git repositories; give them room on cold CI runners.
export default defineConfig({
  test: { environment: 'node', include: ['{src,tests}/**/*.test.ts'], testTimeout: 30_000 },
});
