// Storybook with the Rsbuild builder (ADR 0004 R14): the same bundler as the apps, so CSS Modules and the token CSS
// behave as in the shell. FE-04: every component has stories for all its states; .storybook/test-runner.ts runs axe
// on each of them in both modes, visual/ compares screenshots (TS-07).
import type { StorybookConfig } from 'storybook-react-rsbuild';

const config: StorybookConfig = {
  framework: { name: 'storybook-react-rsbuild', options: {} },
  stories: ['../src/**/*.stories.tsx'],
  addons: ['@storybook/addon-a11y'],
  // The landing page pictures live in the shell's public/img; the stories reference them as /img/... like the shell.
  staticDirs: [{ from: '../../../apps/shell/public/img', to: '/img' }],
  core: { disableTelemetry: true },
  typescript: { reactDocgen: false },
};

export default config;
