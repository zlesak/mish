// Rspack loader of ./isolated-worker.ts: compiles a Web Worker file (`*.worker.ts` referenced by `new URL(…,
// import.meta.url)`) in a child compiler and returns the bundled script, which the rule emits as a plain asset file.
// The child compiler applies none of the parent's Module Federation plugins, so the worker gets no federation runtime:
// that runtime expects the shell's `_FEDERATION_RUNTIME_CORE` on the page's global object and throws in a worker
// realm (zlesak/mish, BUG 1 of the real-model validation). Modelled on Rsbuild's inline `?worker` loader, except the
// result is a same-origin file (CSP worker-src 'self'), not a blob: URL.
import path from 'node:path';
import type { Rspack } from '@rsbuild/core';

const JS_FILE = /\.m?js(?:\?.*)?$/;
const SOURCE_MAPPING_URL = /(?:\/\*# sourceMappingURL=.*?\*\/|\/\/# sourceMappingURL=.*)$/gm;

export default function isolatedWorkerLoader(this: Rspack.LoaderContext): void {
  const callback = this.async();
  const compiler = this._compiler;
  const compilation = this._compilation;
  const { rspack } = compiler;
  const { outputOptions } = compilation;
  const child = compilation.createChildCompiler(
    `mish-isolated-worker ${this.resourcePath}`,
    {
      publicPath: outputOptions.publicPath,
      globalObject: 'self',
      // A classic script: one file, no chunk loading (the worker must not split; checked below).
      module: false,
      // The parent's file name pattern would place the bundle among the app's chunks; it is removed from the parent
      // right after the child run, the asset module emits the result under its own name.
      filename: `isolated-worker/[name].js`,
    },
    [],
  );
  new rspack.webworker.WebWorkerTemplatePlugin().apply(child);
  new rspack.LoaderTargetPlugin('webworker').apply(child);
  const parser = child.options.module.parser ?? {};
  child.options.module = {
    ...child.options.module,
    parser: { ...parser, javascript: { ...parser.javascript, dynamicImportMode: 'eager' } },
  };
  new rspack.EntryPlugin(path.dirname(this.resourcePath), this.resourcePath, {
    name: path.parse(this.resourcePath).name,
  }).apply(child);

  child.runAsChild((error, entries, childCompilation) => {
    if (error) return callback(error);
    const files = [...(entries?.[0]?.files ?? [])].filter((file) => JS_FILE.test(file));
    const assets = childCompilation?.getAssets().map((asset) => asset.name) ?? [];
    const [file] = files;
    if (!childCompilation || !file) {
      return callback(new Error(`[mish:isolated-worker] no output for ${this.resourcePath}`));
    }
    if (assets.some((name) => name !== file && JS_FILE.test(name))) {
      return callback(
        new Error(`[mish:isolated-worker] ${this.resourcePath} must be one file (no dynamic imports): ${assets}`),
      );
    }
    const source = childCompilation.getAsset(file)?.source.source().toString() ?? '';
    for (const name of assets) if (compilation.getAsset(name)) compilation.deleteAsset(name);
    for (const dependency of childCompilation.fileDependencies) this.addDependency(dependency);
    for (const dependency of childCompilation.contextDependencies) this.addContextDependency(dependency);
    for (const dependency of childCompilation.missingDependencies) this.addMissingDependency(dependency);
    callback(null, source.replace(SOURCE_MAPPING_URL, ''));
  });
}
