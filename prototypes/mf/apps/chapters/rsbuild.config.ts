import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import { shared } from '../../scripts/shared.mjs';
import { ModuleMapPlugin } from '../../scripts/module-map.mjs';

export default defineConfig({
  plugins: [
    pluginReact(),
    pluginModuleFederation({
      name: 'chapters',
      filename: 'remoteEntry.js',
      exposes: { './App': './src/App.tsx' },
      shared,
      // 'loaded-first': a remoteEntry is fetched only when its route is used; the default 'version-first'
      // fetches every remoteEntry at start-up to compare versions, which one lockfile makes pointless (MF-01).
      shareStrategy: 'loaded-first',
      dts: false,
      // Use the runtime core provided by the shell instead of bundling it into remoteEntry.js.
      experiments: { externalRuntime: true, optimization: { disableSnapshot: true, target: 'web' } },
    }),
  ],
  // Served from the same release as the shell, under /remotes/chapters/ (MF-04).
  // Without splitChunks every shared fallback and every expose is one self-contained chunk, so the
  // three/examples loaders end up in the @mish/3d-viewer chunk instead of a separate vendor chunk.
  performance: { chunkSplit: { strategy: 'all-in-one' } },
  output: { assetPrefix: '/remotes/chapters/', distPath: { root: 'dist' } },
  tools: { htmlPlugin: false, rspack: { plugins: [new ModuleMapPlugin()] } },
});
