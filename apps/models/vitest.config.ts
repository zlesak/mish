import { defineConfig } from 'vitest/config';
import { withCiTimeouts } from '../../vitest.ci.js';

// .glb files are assets (URLs), as in the Rsbuild build.
export default defineConfig({
  assetsInclude: ['**/*.glb'],
  test: withCiTimeouts({ environment: 'node', include: ['{src,tests}/**/*.test.{ts,tsx}'] }),
});
