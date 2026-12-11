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
