import { defineConfig, type RsbuildConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import { federationDefaults, hostSplitChunks, hostExperiments } from '@mish/mf-config';
import { fixtureShared } from '../shared';
import { UiChunkMap } from '../uiChunkMap';

// Same federation settings as apps/shell (host role, hostSplitChunks), so the e2e test exercises the real config.
export default defineConfig({
  root: import.meta.dirname,
  source: { entry: { index: './index.ts' } },
  plugins: [
    pluginReact(),
    pluginModuleFederation({
      name: 'fixture_host',
      remotes: { fixture_remote: 'fixture_remote@/remote/remoteEntry.js' },
      shared: fixtureShared('host', import.meta.dirname),
      ...federationDefaults,
      experiments: hostExperiments,
    }),
  ],
  html: { template: './index.html' },
  splitChunks: hostSplitChunks,
  output: { assetPrefix: '/', distPath: { root: '../../dist/mf-fixture' }, cleanDistPath: true },
  tools: { rspack: { plugins: [new UiChunkMap()] } },
} satisfies RsbuildConfig);
