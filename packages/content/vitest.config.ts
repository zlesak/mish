import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { withCiTimeouts } from '../../vitest.ci.js';

// Tests run against the sources: the renderer imports the core by its package name, which here means src/ (as in
// tsconfig `paths`), so `test` needs no build of this package first. *.test.tsx run in jsdom (per-file environment).
export default defineConfig({
  resolve: { alias: { '@mish/content': path.join(import.meta.dirname, 'src/index.ts') } },
  test: withCiTimeouts({ environment: 'node', include: ['{src,tests}/**/*.test.{ts,tsx}'] }),
});
