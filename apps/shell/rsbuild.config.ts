import { defineConfig, type RsbuildConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import {
  federationDefaults,
  hostSplitChunks,
  hostExperiments,
  remoteNames,
  remotePublicPath,
  sharedSingletons,
} from '@mish/mf-config';
import { ChunkMapPlugin } from '@mish/mf-config/chunk-map';
import { pluginIsolatedWorkers } from '@mish/mf-config/isolated-worker';
import pkg from './package.json' with { type: 'json' };
import { scanDefine } from './scan-setting';

// Provided entries are paths relative to this directory, the build context: the bundle carries them as written (#514).
const shared = sharedSingletons(pkg, { role: 'host', root: import.meta.dirname });
// Singletons the shell provides from its own entry of the symbols the apps use (src/shared), not the whole package: a
// shared module is not tree-shaken. The shell registers them first, so theirs are the copies every remote gets.
const ownEntries = {
  'react-router': './src/shared/react-router.ts',
  '@tanstack/react-query': './src/shared/react-query.ts',
  three: './src/shared/three.ts',
};
for (const [name, file] of Object.entries(ownEntries)) {
  const singleton = shared[name];
  if (!singleton) throw new Error(`${name} is not a shared singleton`);
  shared[name] = { ...singleton, import: file } as typeof singleton;
}

// Remotes live in the same release under /remotes/<name>/ (MF-04: one build, one release).
export default defineConfig({
  plugins: [
    pluginReact(),
    // The landing stage loads the viewer (StageView.tsx), whose Web Workers must be built without the federation runtime,
    // which throws in a worker: the same as in the remotes with a scene.
    pluginIsolatedWorkers(),
    pluginModuleFederation({
      name: 'shell',
      remotes: Object.fromEntries(remoteNames.map((name) => [name, `${name}@${remotePublicPath(name)}remoteEntry.js`])),
      // Host: provides every shared singleton, including all @mish/ui entries (hostOnly in @mish/mf-config).
      shared,
      ...federationDefaults,
      experiments: hostExperiments,
    }),
  ],
  source: { define: scanDefine() },
  html: { template: './index.html' },
  // Every shared fallback is one self-contained chunk (prototype finding, zlesak/mish#5), except the React Aria code
  // common to several @mish/ui entries (hostSplitChunks): without splitting every @mish/ui entry would carry its own
  // copy of React Aria (W6 mutant M7: 132.8 kB instead of 76.3 kB on a listing route).
  splitChunks: hostSplitChunks,
  performance: {
    // The interface fonts (body 400/600, headings 600/700, latin subset) are fetched with the HTML, not only once the CSS
    // is parsed and a text uses them (CLS, src/fonts.css). The hrefs are the build's own hashed asset URLs.
    preload: {
      type: 'all-assets',
      include: /(?:source-sans-3-latin-(?:400|600)|plus-jakarta-sans-latin-(?:600|700))-normal\.[\da-f]+\.woff2$/,
    },
  },
  output: {
    assetPrefix: '/',
    distPath: { root: 'dist' },
    // Two characters less for each file in the runtime's list of chunks, which every page downloads (nfr.md: the
    // shell's own code): about 0.3 kB (#818 added a catalogue file for each language of four namespaces).
    filenameHash: 'contenthash:8',
    // The landing page's screenshots for teachers are those of the guides (one source, #611).
    copy: ['chapter-edit-editor', 'quiz-edit-texture', 'quiz-results-overview'].map((name) => ({
      from: `../api/guides/img/${name}.webp`,
      to: 'landing/guides/[name][ext]',
    })),
  },
  // chunk-map.json: which file holds which package (MF-01 / MF-05 checks, @mish/mf-config/checks).
  tools: { rspack: { plugins: [new ChunkMapPlugin()] } },
  // Dev: the Keycloak realm (infra/) trusts http://localhost:3000/* as the shell's redirect URI, so the port must not
  // drift to 3001 when 3000 is taken. /api goes to the API dev server (apps/api, port 3100) like nginx does in the stack.
  server: {
    port: 3000,
    strictPort: true,
    proxy: { '/api': 'http://localhost:3100' },
  },
} satisfies RsbuildConfig);
