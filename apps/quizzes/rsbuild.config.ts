import { defineConfig, type RsbuildConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import { federationDefaults, remoteExperiments, remotePublicPath, sharedSingletons } from '@mish/mf-config';
import { ChunkMapPlugin } from '@mish/mf-config/chunk-map';
import { pluginIsolatedWorkers } from '@mish/mf-config/isolated-worker';
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  plugins: [
    pluginReact(),
    // Web Workers (the viewer's area-highlight worker) built without the federation runtime, which throws in a worker.
    pluginIsolatedWorkers(),
    pluginModuleFederation({
      name: 'quizzes',
      filename: 'remoteEntry.js',
      // MF-03: one expose, the page component typed by @mish/mf-config/contract; the shell never reaches into anything else.
      exposes: { './App': './src/App.tsx' },
      // Remote: @mish/ui comes only from the shell (hostOnly in @mish/mf-config).
      shared: sharedSingletons(pkg, { role: 'remote' }),
      ...federationDefaults,
      experiments: remoteExperiments,
    }),
  ],
  // Every shared fallback and expose is one self-contained chunk (prototype finding, zlesak/mish#5).
  splitChunks: false,
  // Served from the same release as the shell, under /remotes/quizzes/ (MF-04). No HTML page of its own.
  output: { assetPrefix: remotePublicPath('quizzes'), distPath: { root: 'dist' } },
  tools: {
    htmlPlugin: false,
    rspack: {
      plugins: [new ChunkMapPlugin()],
    },
  },
} satisfies RsbuildConfig);
