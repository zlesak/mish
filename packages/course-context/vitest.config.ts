import { defineConfig } from 'vitest/config';
import { withCiTimeouts } from '../../vitest.ci.js';

// index.test.ts runs in jsdom (per-file `@vitest-environment`: sessionStorage).
export default defineConfig({ test: withCiTimeouts({ environment: 'node', include: ['{src,tests}/**/*.test.ts'] }) });
