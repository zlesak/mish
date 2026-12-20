import { defineConfig } from 'vitest/config';
import { withCiTimeouts } from '../../vitest.ci.js';

// web.test.ts runs in jsdom (per-file `@vitest-environment`), the rest in node.
export default defineConfig({
  test: withCiTimeouts({ environment: 'node', include: ['{src,tests}/**/*.test.{ts,tsx}'] }),
});
