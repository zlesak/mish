// Rsbuild plugin: Web Workers built outside Module Federation. The federation plugin injects its runtime into every
// entry chunk, including the async entry of `new Worker(new URL('./x.worker.ts', import.meta.url))`; in a remote that
// runtime is external (`_FEDERATION_RUNTIME_CORE`, provided by the shell on the page) and the worker throws on start
// (BUG 1 of the real-model validation: no area highlight in the release build). With this plugin a worker file is
// referenced as an asset instead, `new Worker(new URL('./x.worker.ts', import.meta.url))` split into two statements,
// and its bundle comes from a child compiler without the federation plugins (./isolated-worker-loader.ts).
// checkWorkerIsolation (./checks.ts) fails the release if a worker carries the federation runtime anyway.
import { fileURLToPath } from 'node:url';
import type { RsbuildPlugin } from '@rsbuild/core';

/** A worker file: `<name>.worker.ts` (or .js/.mts/.mjs). */
export const WORKER_FILE = /\.worker\.[cm]?[jt]s$/;
/** Where isolated workers land in an app's dist (the release check reads them from here). */
export const WORKER_DIR = 'static/js/worker/';

export function pluginIsolatedWorkers(): RsbuildPlugin {
  return {
    name: 'mish:isolated-workers',
    setup(api) {
      api.modifyBundlerChain((chain) => {
        chain.module
          .rule('mish-isolated-worker')
          .test(WORKER_FILE)
          // Only `new URL(…)` references: Rsbuild's script rule skips them, so the file is not also compiled as a
          // module of the app. A `new Worker(new URL(…))` is a worker dependency and is left to Rspack (and fails
          // checkWorkerIsolation in a federated build).
          .dependency('url')
          .type('asset/resource')
          .set('generator', { filename: `${WORKER_DIR}[name].[contenthash:10].js` })
          .use('isolated-worker')
          .loader(fileURLToPath(new URL('./isolated-worker-loader.ts', import.meta.url)));
      });
    },
  };
}
