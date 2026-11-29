// Storybook of @mish/content (the reader, R34) with the same Rsbuild builder as @mish/ui and @mish/3d-viewer
// (ADR 0004 R14); rsbuild.config.ts maps @mish/content to src/, so no build of the package is needed first.
import type { StorybookConfig } from 'storybook-react-rsbuild';

const config: StorybookConfig = {
  framework: { name: 'storybook-react-rsbuild', options: {} },
  stories: ['../src/**/*.stories.tsx'],
  addons: ['@storybook/addon-a11y'],
  core: { disableTelemetry: true },
  typescript: { reactDocgen: false },
};

export default config;
