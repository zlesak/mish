import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import { federationDefaults, remoteExperiments, remotePublicPath, sharedSingletons } from '@mish/mf-config';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  plugins: [
    pluginReact(),
    pluginModuleFederation({
      name: 'models',
      filename: 'remoteEntry.js',
      // MF-03: one expose, the typed page component; the shell never reaches into anything else.
      exposes: { './App': './src/App.tsx' },
      shared: sharedSingletons(pkg),
      ...federationDefaults,
      experiments: remoteExperiments,
    }),
  ],
  // Every shared fallback and expose is one self-contained chunk (prototype finding, zlesak/mish#5).
  performance: { chunkSplit: { strategy: 'all-in-one' } },
  // Served from the same release as the shell, under /remotes/models/ (MF-04). No HTML page of its own.
  output: { assetPrefix: remotePublicPath('models'), distPath: { root: 'dist' } },
  tools: { htmlPlugin: false },
});
