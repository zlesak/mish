// Builds two fixture remotes that both use three, through the real @mish/mf-config settings (remote experiments,
// loaded-first, all-in-one, ChunkMapPlugin), with three shared the way the apps share it once @mish/3d-viewer lands
// (W9). A variant breaks one remote the way the prototype's MF-01 mutants did.
import path from 'node:path';
import { createRsbuild } from '@rsbuild/core';
import { pluginModuleFederation } from '@module-federation/rsbuild-plugin';
import { federationDefaults, remoteExperiments, sharedSingletons, singletons } from '../index.js';
import { ChunkMapPlugin } from '../src/chunk-map.ts';
import { pluginIsolatedWorkers } from '../src/isolated-worker.ts';

export const THREE_VERSION = '0.187.0';
/**
 * `three` shared exactly as the apps share it: the entry from the real sharedSingletons (other singletons get
 * placeholder pins only to satisfy its checks and are left out; the fixture uses none of them).
 */
const pins = Object.fromEntries(
  [...new Set(Object.values(singletons))].map((pkg) => [
    pkg,
    pkg.startsWith('@mish/') ? 'workspace:*' : pkg === 'three' ? THREE_VERSION : '0.0.0',
  ]),
);
const threeEntry = sharedSingletons({ name: 'mf-fixture', dependencies: pins }, { role: 'remote' })['three'];
if (!threeEntry) throw new Error('three is not a shared singleton in @mish/mf-config');
export const threeShared = { three: threeEntry };

export type Variant = 'baseline' | 'unshared-three' | 'deep-import' | 'addon-import';

export async function buildRemote(
  name: string,
  entry: string,
  outDir: string,
  shareThree: boolean,
  { isolatedWorkers = false }: { isolatedWorkers?: boolean } = {},
): Promise<void> {
  const rsbuild = await createRsbuild({
    cwd: import.meta.dirname,
    rsbuildConfig: {
      root: import.meta.dirname,
      source: { entry: {} },
      plugins: [
        ...(isolatedWorkers ? [pluginIsolatedWorkers()] : []),
        pluginModuleFederation({
          name,
          filename: 'remoteEntry.js',
          exposes: { './Scene': entry },
          shared: shareThree ? threeShared : {},
          ...federationDefaults,
          experiments: remoteExperiments,
        }),
      ],
      performance: { chunkSplit: { strategy: 'all-in-one' } },
      output: { assetPrefix: `/remotes/${name}/`, distPath: { root: outDir }, cleanDistPath: true, minify: false },
      tools: { htmlPlugin: false, rspack: { plugins: [new ChunkMapPlugin()] } },
      logLevel: 'error',
    },
  });
  await rsbuild.build();
}

/** Builds remote_a (always correct) and remote_b (the variant) into <outDir>/remotes/<name>. */
export async function buildFixture(variant: Variant, outDir: string): Promise<void> {
  await buildRemote('remote_a', './scene.ts', path.join(outDir, 'remotes/remote_a'), true);
  const entry = {
    baseline: './scene.ts',
    'unshared-three': './scene.ts',
    'deep-import': './deep-import.ts',
    'addon-import': './addon-import.ts',
  }[variant];
  await buildRemote('remote_b', entry, path.join(outDir, 'remotes/remote_b'), variant !== 'unshared-three');
}
