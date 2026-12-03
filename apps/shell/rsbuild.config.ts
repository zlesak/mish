import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import {
  federationDefaults,
  hostChunkSplit,
  hostExperiments,
  remoteNames,
  remotePublicPath,
  sharedSingletons,
} from '@mish/mf-config';
import { ChunkMapPlugin } from '@mish/mf-config/chunk-map';
import pkg from './package.json' with { type: 'json' };

// Remotes live in the same release under /remotes/<name>/ (MF-04: one build, one release).
export default defineConfig({
  plugins: [
    pluginReact(),
    pluginModuleFederation({
      name: 'shell',
      remotes: Object.fromEntries(remoteNames.map((name) => [name, `${name}@${remotePublicPath(name)}remoteEntry.js`])),
      // Host: provides every shared singleton, including all @mish/ui entries (hostOnly in @mish/mf-config).
      shared: sharedSingletons(pkg, { role: 'host' }),
      ...federationDefaults,
      experiments: hostExperiments,
    }),
  ],
  html: { template: './index.html' },
  // Every shared fallback is one self-contained chunk (prototype finding, zlesak/mish#5), except the React Aria code
  // common to several @mish/ui entries (hostChunkSplit): with plain all-in-one every @mish/ui entry would carry its own
  // copy of React Aria (W6 mutant M7: 132.8 kB instead of 76.3 kB on a listing route).
  performance: {
    chunkSplit: hostChunkSplit,
    // The interface fonts (body 400/600, headings 600/700, latin subset) are fetched with the HTML, not only once the CSS
    // is parsed and a text uses them (CLS, src/fonts.css). The hrefs are the build's own hashed asset URLs.
    preload: {
      type: 'all-assets',
      include: /(?:source-sans-3-latin-(?:400|600)|plus-jakarta-sans-latin-(?:600|700))-normal\.[\da-f]+\.woff2$/,
    },
  },
  output: { assetPrefix: '/', distPath: { root: 'dist' } },
  // chunk-map.json: which file holds which package (MF-01 / MF-05 checks, @mish/mf-config/checks).
  tools: { rspack: { plugins: [new ChunkMapPlugin()] } },
  // Dev: the Keycloak realm (infra/) trusts http://localhost:3000/* as the shell's redirect URI, so the port must not
  // drift to 3001 when 3000 is taken. /api goes to the API dev server (apps/api, port 3100) like nginx does in the stack.
  server: {
    port: 3000,
    strictPort: true,
    proxy: { '/api': 'http://localhost:3100' },
  },
});
