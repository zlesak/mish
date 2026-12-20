import { defineConfig } from 'vitest/config';
import { withCiTimeouts } from '../../vitest.ci.js';

// Pure helpers here; the form itself is tested where it is used (the chapter's access panel, the course's access).
export default defineConfig({
  test: withCiTimeouts({ environment: 'node', include: ['{src,tests}/**/*.test.{ts,tsx}'] }),
});
