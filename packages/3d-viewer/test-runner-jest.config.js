// @ts-check
// Jest config of the Storybook test-runner: full Chromium (`channel: 'chromium'`) instead of the headless shell,
// the same browser locally and in CI. #305: `STORYBOOK_BROWSER=webkit` (or firefox) runs it in that engine instead
// (`pnpm test-storybook:webkit`); the CSS 3D view cube has its own pixel check there.
import { getJestConfig } from '@storybook/test-runner';

const base = getJestConfig();
const jestPlaywright = base.testEnvironmentOptions?.['jest-playwright'] ?? {};
const browser = process.env['STORYBOOK_BROWSER'] ?? 'chromium';

export default {
  ...base,
  // No HTML snapshots; the default serializer's dependency is removed (pnpm-workspace.yaml overrides).
  snapshotSerializers: [],
  // #486: one test is the play plus postVisit (.storybook/test-runner.ts), so its waits add up: the longest single
  // wait is 30 s (the WebGL render under SwiftShader), and AreaCalloutsDotInside chains the render, its settle waits
  // and six views of settle checks and screenshots. On a loaded CI runner it went past Jest's default 15 s, which cut
  // it off mid-wait. 60 s is twice the longest single wait and still stops a real hang.
  testTimeout: 60_000,
  testEnvironmentOptions: {
    ...base.testEnvironmentOptions,
    'jest-playwright': {
      ...jestPlaywright,
      browsers: [browser],
      launchOptions: {
        ...jestPlaywright.launchOptions,
        ...(browser === 'chromium' ? { channel: 'chromium' } : {}),
      },
    },
  },
};
