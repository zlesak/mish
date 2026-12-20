import { defineConfig } from 'vitest/config';

// collector.test.ts runs in jsdom (per-file `@vitest-environment`), the rest in node.
export default defineConfig({ test: { environment: 'node', include: ['{src,tests}/**/*.test.ts'] } });
