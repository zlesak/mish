import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
import { serverSuite } from '../../vitest.ci.js';

// Same SWC setup as apps/api: Nest DI needs decorator metadata, which esbuild/oxc do not emit (R4).
export default defineConfig({
  plugins: [
    swc.vite({
      module: { type: 'es6' },
      jsc: {
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
      },
    }),
  ],
  test: serverSuite('service-kit', {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Integration tests (outbox, queue, idempotency) need a Mongo replica set: one Testcontainers container per run.
    globalSetup: ['./src/testing/mongo.ts'],
    hookTimeout: 120_000,
  }),
});
