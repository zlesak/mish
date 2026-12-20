import { defineConfig } from 'vitest/config';
import { withCiTimeouts } from '../../vitest.ci.js';

// collector.test.ts and react.test.tsx run in jsdom (per-file `@vitest-environment`), the size test in node.
export default defineConfig({
  test: withCiTimeouts({ environment: 'node', include: ['{src,tests}/**/*.test.{ts,tsx}'] }),
});
