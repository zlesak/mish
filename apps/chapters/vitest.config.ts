import { defineConfig } from 'vitest/config';

// .glb files are assets (URLs), as in the Rsbuild build.
export default defineConfig({
  assetsInclude: ['**/*.glb'],
  test: { environment: 'node', include: ['src/**/*.test.{ts,tsx}'] },
});
