import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import { shared } from '../../scripts/shared.mjs';
import { ModuleMapPlugin } from '../../scripts/module-map.mjs';

// Remotes live in the same release under /remotes/<name>/ (MF-04: one build, one release).
export default defineConfig({
  plugins: [
    pluginReact(),
    pluginModuleFederation({
      name: 'shell',
      remotes: {
        models: 'models@/remotes/models/remoteEntry.js',
        chapters: 'chapters@/remotes/chapters/remoteEntry.js',
      },
      shared,
      // 'loaded-first': a remoteEntry is fetched only when its route is used; the default 'version-first'
      // fetches every remoteEntry at start-up to compare versions, which one lockfile makes pointless (MF-01).
      shareStrategy: 'loaded-first',
      dts: false,
      // The shell provides the MF runtime core once; remotes do not bundle their own copy (smaller remoteEntry).
      experiments: { provideExternalRuntime: true, optimization: { disableSnapshot: true, target: 'web' } },
    }),
  ],
  html: { template: './index.html', title: 'MISH – prototyp Module Federation' },
  // Without splitChunks every shared fallback and every expose is one self-contained chunk, so the
  // three/examples loaders end up in the @mish/3d-viewer chunk instead of a separate vendor chunk.
  performance: { chunkSplit: { strategy: 'all-in-one' } },
  output: { assetPrefix: '/', distPath: { root: 'dist' } },
  tools: { rspack: { plugins: [new ModuleMapPlugin()] } },
});
