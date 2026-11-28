import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// R4: Vitest for NestJS too. esbuild/oxc do not emit decorator metadata, so Nest DI (constructor injection by type)
// would silently get `undefined`; SWC with decoratorMetadata keeps it. src/app.test.ts proves it.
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
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
