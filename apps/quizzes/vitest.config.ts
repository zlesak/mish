import { defineConfig } from 'vitest/config';
import { withCiTimeouts } from '../../vitest.ci.js';

export default defineConfig({
  test: withCiTimeouts({ environment: 'node', include: ['tests/**/*.test.{ts,tsx}'] }),
});
