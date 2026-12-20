import { defineConfig } from 'vitest/config';

// Pure, CPU-bound tests: fast-check properties run thousands of generated quizzes (TS-03). On a slow CI runner
// one property can take longer than vitest's default 5 s, so the package gets a 60 s per-test limit; a hang still
// fails, and no test here waits on I/O or timers.
export default defineConfig({
  test: { environment: 'node', include: ['{src,tests}/**/*.test.ts'], testTimeout: 60_000 },
});
