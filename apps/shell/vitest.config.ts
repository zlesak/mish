import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Remotes resolve only through Module Federation at runtime; unit tests get a stub instead.
  resolve: { alias: { 'models/App': fileURLToPath(new URL('./src/test/remote-stub.tsx', import.meta.url)) } },
  test: { environment: 'node', include: ['src/**/*.test.{ts,tsx}'] },
});
