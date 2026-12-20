import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { withCiTimeouts } from '../../vitest.ci.js';

const stub = fileURLToPath(new URL('./src/test/remote-stub.tsx', import.meta.url));

export default defineConfig({
  // Remotes resolve only through Module Federation at runtime; unit tests get a stub instead.
  resolve: { alias: { 'models/App': stub, 'chapters/App': stub, 'quizzes/App': stub, 'courses/App': stub } },
  test: withCiTimeouts({ environment: 'node', include: ['{src,tests}/**/*.test.{ts,tsx}'] }),
});
