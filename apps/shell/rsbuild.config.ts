import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import {
  federationDefaults,
  hostChunkSplit,
  hostExperiments,
  remotePublicPath,
  sharedSingletons,
} from '@mish/mf-config';
import pkg from './package.json' with { type: 'json' };

// Remotes live in the same release under /remotes/<name>/ (MF-04: one build, one release).
export default defineConfig({
  plugins: [
    pluginReact(),
    pluginModuleFederation({
      name: 'shell',
      remotes: {
        models: `models@${remotePublicPath('models')}remoteEntry.js`,
      },
      // Host: provides every shared singleton, including all @mish/ui entries (hostOnly in @mish/mf-config).
      shared: sharedSingletons(pkg, { role: 'host' }),
      ...federationDefaults,
      experiments: hostExperiments,
    }),
  ],
  html: { template: './index.html' },
  // Every shared fallback is one self-contained chunk (prototype finding, zlesak/mish#5), except the React Aria code
  // common to several @mish/ui entries (hostChunkSplit).
  performance: { chunkSplit: hostChunkSplit },
  output: { assetPrefix: '/', distPath: { root: 'dist' } },
  // Dev: the Keycloak realm (infra/) trusts http://localhost:3000/* as the shell's redirect URI, so the port must not
  // drift to 3001 when 3000 is taken. /api goes to the API dev server (apps/api, port 3100) like nginx does in the stack.
  server: {
    port: 3000,
    strictPort: true,
    proxy: { '/api': 'http://localhost:3100' },
  },
});
