import { defineConfig } from 'vitest/config';
import { withCiTimeouts } from '../../vitest.ci.js';

// The helpers run in node; the form and the hooks name jsdom in their files.
export default defineConfig({
  test: withCiTimeouts({ environment: 'node', include: ['tests/**/*.test.{ts,tsx}'] }),
});
