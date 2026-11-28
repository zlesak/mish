import { defineConfig } from 'vitest/config';

// Linting the virtual mutants loads the TypeScript resolver once per worker; give it room on cold CI runners.
export default defineConfig({ test: { environment: 'node', testTimeout: 30_000 } });
