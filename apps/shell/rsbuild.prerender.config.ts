import { defineConfig } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';
import { remoteNames } from '@mish/mf-config';
import { scanDefine } from './scan-setting';

// Build-time render of the landing page (VO-06, src/landing/prerender.tsx): a Node bundle without Module Federation,
// run once after the app build. CSS Modules get the same class names as in the app build (same root, same files,
// rsbuild's default name pattern); prerender.tsx fails the build if a class is missing from the app's CSS.
export default defineConfig({
  plugins: [pluginReact()],
  source: { entry: { prerender: './src/landing/prerender.tsx' }, define: scanDefine() },
  resolve: {
    alias: {
      ...Object.fromEntries(remoteNames.map((name) => [`${name}/App`, './src/landing/no-remote.tsx'])),
      // The stage's viewer is fetched in the browser only (StageView.tsx); the render never runs effects, so it gets none.
      '@mish/3d-viewer': './src/landing/no-viewer.ts',
    },
  },
  output: {
    target: 'node',
    module: true,
    distPath: { root: 'node_modules/.cache/mish-prerender' },
    cleanDistPath: true,
    minify: false,
  },
});
