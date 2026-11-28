// Rspack plugin: writes module-map.json next to the build — for every emitted JS file, the npm packages
// (or workspace packages) whose modules it contains, including modules concatenated by scope hoisting.
// The "three once" check uses it to find three code in ANY downloaded file, not only in files the MF
// manifest declares as the shared `three` chunk (#13 can turn this into the CI check from MF-01).
const pkgOf = (name = '') => {
  const p = name.replace(/\\/g, '/');
  const nm = p.lastIndexOf('node_modules/');
  if (nm >= 0) {
    const rest = p.slice(nm + 'node_modules/'.length).split('/');
    const pkg = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
    const sub = rest.slice(rest[0].startsWith('@') ? 2 : 1).join('/');
    // three/build + three/src = three core; three/examples = addons used by @mish/3d-viewer
    if (pkg === 'three') return sub.startsWith('examples/') ? 'three/examples' : 'three';
    return pkg;
  }
  const ws = p.match(/packages\/(ui|3d-viewer)\//);
  if (ws) return `@mish/${ws[1]}`;
  return null; // app source or runtime code
};

export class ModuleMapPlugin {
  apply(compiler) {
    compiler.hooks.done.tap('ModuleMapPlugin', (stats) => {
      // ids/orphan/dependent are needed, otherwise nested (concatenated) modules come without names
      const json = stats.toJson({ all: false, chunks: true, chunkModules: true, nestedModules: true, ids: true, cachedModules: true, orphanModules: true, dependentModules: true });
      const map = {};
      for (const chunk of json.chunks ?? []) {
        const pkgs = new Set();
        // MF placeholder modules (provide/consume shared, remotes, container entry) only reference a package;
        // they contain no code of it, so they are skipped.
        const SKIP = new Set(['provide-module', 'consume-shared-module', 'remote-module', 'fallback-module']);
        const visit = (m) => {
          if (SKIP.has(m.moduleType) || /^(provide shared|consume shared|container entry|remote )/.test(m.identifier ?? '')) return;
          const pkg = pkgOf(m.name) ?? pkgOf(m.identifier);
          if (pkg) pkgs.add(pkg);
          for (const inner of m.modules ?? []) visit(inner);
        };
        for (const m of chunk.modules ?? []) visit(m);
        for (const f of chunk.files ?? []) if (f.endsWith('.js')) map[f] = [...new Set([...(map[f] ?? []), ...pkgs])].sort();
      }
      const fs = compiler.outputFileSystem;
      const out = `${compiler.options.output.path}/module-map.json`;
      fs.writeFile(out, JSON.stringify(map, null, 2), (err) => err && console.error(err));
    });
  }
}
