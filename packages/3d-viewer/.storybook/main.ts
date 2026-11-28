// Storybook of @mish/3d-viewer with the same Rsbuild builder as @mish/ui (ADR 0004 R14). `fixtures/` is served as
// static files, so the stories load the generated test model sample_model.glb over HTTP like the app will (R16 path included).
import type { StorybookConfig } from 'storybook-react-rsbuild';

const config: StorybookConfig = {
  framework: { name: 'storybook-react-rsbuild', options: {} },
  stories: ['../src/**/*.stories.tsx'],
  staticDirs: [{ from: '../fixtures', to: '/fixtures' }],
  addons: ['@storybook/addon-a11y'],
  core: { disableTelemetry: true },
  typescript: { reactDocgen: false },
};

export default config;
