// Storybook of @mish/content (the reader, R34) with the same Rsbuild builder as @mish/ui and @mish/3d-viewer
// (ADR 0004 R14); rsbuild.config.ts maps @mish/content to src/, so no build of the package is needed first.
import type { StorybookConfig } from 'storybook-react-rsbuild';

const config: StorybookConfig = {
  framework: { name: 'storybook-react-rsbuild', options: {} },
  stories: ['../src/**/*.stories.tsx'],
  addons: ['@storybook/addon-a11y'],
  core: { disableTelemetry: true },
  typescript: { reactDocgen: false },
  // The builder's HTML minifier has no safe version and is not installed (pnpm-workspace.yaml).
  rsbuildFinal: (rsbuild) => ({
    ...rsbuild,
    plugins: rsbuild.plugins?.filter(
      (plugin) => !(plugin && 'name' in plugin && plugin.name === 'plugin-html-minifier-terser'),
    ),
  }),
};

export default config;
