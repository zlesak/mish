// Rspack plugin: emits chunk-map.json next to the build = for every emitted file, the packages and @mish/ui entry
// points whose code it contains, including modules concatenated by scope hoisting (prototype scripts/module-map.mjs,
// packages/ui/mf-fixture/uiChunkMap.ts). The MF-01 and MF-05 checks (./checks.ts) read it instead of guessing from
// chunk names or from mf-manifest.json.
import type { Rspack } from '@rsbuild/core';
import type { ChunkInfo, ChunkMap } from './checks.ts';
import { packageOf, uiEntryOf } from './package-of.ts';

export const CHUNK_MAP_FILE = 'chunk-map.json';

type StatsModule = Rspack.StatsModule;

/** MF registration modules only name a shared module or remote; they contain no code of it. */
const PLACEHOLDER =
  /^(provide shared module|consume shared module|consume-shared-module|remote |container entry|webpack\/container)/;

/** CSS modules (global CSS, CSS Modules, fonts): their JS stub holds no code of the package, and CSS is not budgeted. */
const isCss = (module: StatsModule) =>
  (module.moduleType ?? '').startsWith('css') || /\.css(?:$|[?\s|])/.test(module.nameForCondition ?? module.name ?? '');

/** Packages and @mish/ui entry points whose JavaScript a chunk's modules contain (nested concatenated modules too). */
export function chunkInfo(modules: readonly StatsModule[] | undefined): ChunkInfo {
  const packages = new Set<string>();
  const uiEntries = new Set<string>();
  const visit = (list: readonly StatsModule[] | undefined) => {
    for (const module of list ?? []) {
      const names = [module.name, module.nameForCondition, module.identifier];
      if (names.some((name) => PLACEHOLDER.test(name ?? ''))) continue;
      if (module.moduleType === 'provide-module' || module.moduleType === 'consume-shared-module') continue;
      // Assets (a model file) only add their URL to the chunk; CSS is not budgeted.
      if (!isCss(module) && !(module.moduleType ?? '').startsWith('asset')) {
        for (const name of names) {
          const pkg = packageOf(name);
          if (pkg) packages.add(pkg);
          const entry = uiEntryOf(name);
          if (entry) uiEntries.add(entry);
        }
      }
      visit(module.modules);
    }
  };
  visit(modules);
  return { packages: [...packages].sort(), uiEntries: [...uiEntries].sort() };
}

export class ChunkMapPlugin {
  apply(compiler: Rspack.Compiler): void {
    compiler.hooks.thisCompilation.tap('ChunkMapPlugin', (compilation) => {
      compilation.hooks.processAssets.tap({ name: 'ChunkMapPlugin', stage: 5000 }, () => {
        // ids / cached / orphan / dependent modules: without them the modules concatenated by scope hoisting come
        // without names (prototype finding), and a whole copy of three would be invisible.
        const stats = compilation.getStats().toJson({
          all: false,
          chunks: true,
          chunkModules: true,
          // parents: which chunks load an on-demand one (ChunkInfo.loadedFrom)
          chunkRelations: true,
          nestedModules: true,
          ids: true,
          cachedModules: true,
          orphanModules: true,
          dependentModules: true,
        });
        const map: ChunkMap = {};
        const filesOf = new Map((stats.chunks ?? []).map((chunk) => [chunk.id, chunk.files ?? []]));
        for (const chunk of stats.chunks ?? []) {
          // An async entry chunk is a Web Worker (new Worker(new URL(...))): its own realm, see ChunkInfo.worker.
          const worker = !!chunk.entry && !chunk.initial;
          // An on-demand chunk: the files that load it (ChunkInfo.loadedFrom).
          const loadedFrom =
            !worker && !chunk.initial
              ? [...new Set((chunk.parents ?? []).flatMap((id) => filesOf.get(id) ?? []))]
                  .filter((file) => /\.m?js$/.test(file))
                  .sort()
              : [];
          const info = {
            ...chunkInfo(chunk.modules),
            ...(worker ? { worker: true } : {}),
            ...(loadedFrom.length ? { loadedFrom } : {}),
          };
          for (const file of chunk.files ?? []) {
            const previous: ChunkInfo = map[file] ?? { packages: [], uiEntries: [] };
            map[file] = {
              packages: [...new Set([...previous.packages, ...info.packages])].sort(),
              uiEntries: [...new Set([...previous.uiEntries, ...info.uiEntries])].sort(),
              ...(info.worker || previous.worker ? { worker: true } : {}),
              ...(info.loadedFrom || previous.loadedFrom
                ? { loadedFrom: [...new Set([...(previous.loadedFrom ?? []), ...(info.loadedFrom ?? [])])].sort() }
                : {}),
            };
          }
        }
        compilation.emitAsset(CHUNK_MAP_FILE, new compiler.webpack.sources.RawSource(JSON.stringify(map, null, 2)));
      });
    });
  }
}
