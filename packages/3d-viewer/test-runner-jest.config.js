// @ts-check
// Jest config of the Storybook test-runner: full Chromium (`channel: 'chromium'`) instead of the headless shell,
// the same browser locally and in CI.
import { getJestConfig } from '@storybook/test-runner';

const base = getJestConfig();
const jestPlaywright = base.testEnvironmentOptions?.['jest-playwright'] ?? {};

export default {
  ...base,
  testEnvironmentOptions: {
    ...base.testEnvironmentOptions,
    'jest-playwright': {
      ...jestPlaywright,
      browsers: ['chromium'],
      launchOptions: { ...jestPlaywright.launchOptions, channel: 'chromium' },
    },
  },
};
