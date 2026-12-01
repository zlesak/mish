import { defineConfig } from 'vitest/config';
import { withCiTimeouts } from '../../vitest.ci.js';

export default defineConfig({
  test: withCiTimeouts({
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
  }),
});
