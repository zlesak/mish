import { fileURLToPath } from 'node:url';
import type { ViteUserConfig } from 'vitest/config';

type TestOptions = NonNullable<ViteUserConfig['test']>;

const setupFile = fileURLToPath(new URL('./vitest.ci.setup.ts', import.meta.url));

/**
 * CI-aware timeouts for every jsdom / Testing Library suite (docs/development-guidelines.md, TS-08).
 * GitHub Actions runners are 2-4x slower than a developer machine, so with `CI` set (GitHub sets CI=true) tests get
 * `testTimeout` 20 s, `hookTimeout` 30 s and Testing Library `asyncUtilTimeout` 5 s (through the shared setup file).
 * Without `CI` nothing changes, so a slow test is still noticed locally. Explicit per-file / per-test timeouts win.
 */
export function withCiTimeouts(test: TestOptions): TestOptions {
  const setupFiles = [setupFile, ...(test.setupFiles === undefined ? [] : [test.setupFiles].flat())];
  if (!process.env['CI']) return { ...test, setupFiles };
  return { testTimeout: 20_000, hookTimeout: 30_000, ...test, setupFiles };
}
