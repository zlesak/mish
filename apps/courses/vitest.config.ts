import { defineConfig } from 'vitest/config';
import { withCiTimeouts } from '../../vitest.ci.js';

export default defineConfig({
  test: withCiTimeouts({ environment: 'node', include: ['src/**/*.test.{ts,tsx}'] }),
});
