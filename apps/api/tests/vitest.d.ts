// What the Testcontainers globalSetup (@mish/service-kit/testing/mongo, vitest.config.mts) provides to the tests.
import 'vitest';

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUrl: string;
  }
}
