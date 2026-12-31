import { defineConfig, type RsbuildConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import { federationDefaults, remoteExperiments } from '@mish/mf-config';
import { fixtureShared } from '../shared';
import { UiChunkMap } from '../uiChunkMap';

// Same federation settings as apps/models (remote role: @mish/ui consumed from the host, never bundled).
export default defineConfig({
  root: import.meta.dirname,
  source: { entry: {} },
  plugins: [
    pluginReact(),
    pluginModuleFederation({
      name: 'fixture_remote',
      filename: 'remoteEntry.js',
      exposes: {
        './ButtonPage': './ButtonPage.tsx',
        './ListingPage': './ListingPage.tsx',
        './ListingPagePlain': './ListingPagePlain.tsx',
        './ListingFilterPage': './ListingFilterPage.tsx',
      },
      shared: fixtureShared('remote'),
      ...federationDefaults,
      experiments: remoteExperiments,
    }),
  ],
  splitChunks: false,
  output: { assetPrefix: '/remote/', distPath: { root: '../../dist/mf-fixture/remote' }, cleanDistPath: true },
  tools: { htmlPlugin: false, rspack: { plugins: [new UiChunkMap()] } },
} satisfies RsbuildConfig);
