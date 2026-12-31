import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';
import { serverSuite } from '../../vitest.ci.js';

// R4: Vitest for NestJS too. esbuild/oxc do not emit decorator metadata, so Nest DI (constructor injection by type)
// would silently get `undefined`; SWC with decoratorMetadata keeps it. tests/app.test.ts proves it.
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
  test: serverSuite('api', {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // The operations module's integration tests need a Mongo replica set (Testcontainers, one per run).
    globalSetup: [fileURLToPath(import.meta.resolve('@mish/service-kit/testing/mongo'))],
    hookTimeout: 120_000,
  }),
});
