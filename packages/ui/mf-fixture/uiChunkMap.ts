// Rspack plugin for the MF fixture: writes ui-chunks.json = for every emitted file, the @mish/ui entry points
// (src/entries/<name>.ts, which concatenation keeps as the module name) and the npm packages it contains. The e2e test
// uses it to prove which component code a page downloaded, independent of chunk names and hashes.
import type { Rspack } from '@rsbuild/core';

type StatsModule = Rspack.StatsModule;

export interface ChunkInfo {
  components: string[];
  packages: string[];
}

const COMPONENT = /src[\\/](?:entries[\\/]([\w-]+)\.ts|(?:primitives|patterns)[\\/](\w+)[\\/])/;
const PACKAGE = /node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?((?:@[^\\/]+[\\/])?[^\\/]+)/;

function collect(modules: StatsModule[] | undefined, info: { components: Set<string>; packages: Set<string> }) {
  for (const m of modules ?? []) {
    // MF registration modules name every shared entry; they are not component code.
    if (/^(provide|consume) shared module/.test(m.name ?? '')) continue;
    for (const name of [m.name, m.nameForCondition]) {
      const component = COMPONENT.exec(name ?? '');
      const found = component?.[1] ?? component?.[2];
      if (found) info.components.add(found.toLowerCase());
      const pkg = PACKAGE.exec(name ?? '')?.[1];
      if (pkg) info.packages.add(pkg.replaceAll('\\', '/'));
    }
    collect(m.modules, info);
  }
}

export class UiChunkMap {
  apply(compiler: Rspack.Compiler): void {
    compiler.hooks.thisCompilation.tap('UiChunkMap', (compilation) => {
      compilation.hooks.processAssets.tap({ name: 'UiChunkMap', stage: 5000 }, () => {
        const stats = compilation.getStats().toJson({ all: false, chunks: true, chunkModules: true, modules: false });
        const map: Record<string, ChunkInfo> = {};
        for (const chunk of stats.chunks ?? []) {
          const info = { components: new Set<string>(), packages: new Set<string>() };
          collect(chunk.modules, info);
          for (const file of chunk.files ?? []) {
            map[file] = { components: [...info.components].sort(), packages: [...info.packages].sort() };
          }
        }
        compilation.emitAsset('ui-chunks.json', new compiler.webpack.sources.RawSource(JSON.stringify(map, null, 2)));
      });
    });
  }
}
