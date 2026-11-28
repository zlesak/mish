// @ts-check
// Module Federation settings for the shell and every remote, taken from the prototype (prototypes/mf, zlesak/mish#5).
// One object for all apps, so a singleton cannot be shared in one app and bundled in another (MF-01).

/**
 * Shared singletons (MF-01). The value is the package whose installed version the entry uses.
 * Added with their packages in later items: @mish/ui (#19), @mish/auth (#21), @mish/3d-viewer and three (#20).
 * @type {Readonly<Record<string, string>>}
 */
export const singletons = Object.freeze({
  react: 'react',
  'react/jsx-runtime': 'react',
  'react-dom': 'react-dom',
  'react-dom/client': 'react-dom',
  'react-router': 'react-router',
  '@tanstack/react-query': '@tanstack/react-query',
  '@mish/i18n': '@mish/i18n',
});

/**
 * `shared` for @module-federation/rsbuild-plugin. Versions are the exact pins from the app's package.json; every
 * frontend app pins the same ones (one lockfile, checked by tools/guards), so `strictVersion` never trips at runtime.
 * Our own packages (`@mish/*`) are `workspace:*` dependencies built in the same release (MF-04), so they are shared
 * without a version check (`requiredVersion: false`); every frontend app still declares them like any singleton.
 * @param {{ name: string, dependencies?: Record<string, string> }} appPackage the app's package.json
 */
export function sharedSingletons(appPackage) {
  /** @type {Record<string, import('./index.d.ts').SharedSingleton>} */
  const shared = {};
  for (const [entry, pkg] of Object.entries(singletons)) {
    const version = appPackage.dependencies?.[pkg];
    if (pkg.startsWith('@mish/') && version === 'workspace:*') {
      shared[entry] = { singleton: true, requiredVersion: false };
      continue;
    }
    if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
      const expected = pkg.startsWith('@mish/') ? 'workspace:*' : 'an exact version';
      throw new Error(
        `${appPackage.name}: shared singleton ${pkg} must be an exact dependency, ${expected} (got ${version ?? 'none'})`,
      );
    }
    shared[entry] = { singleton: true, requiredVersion: version, strictVersion: true, version };
  }
  return shared;
}

/**
 * Options common to the host and remotes.
 * - shareStrategy 'loaded-first': a remoteEntry is fetched only when its route is used; the default 'version-first'
 *   fetches every remoteEntry at start-up to compare versions, which one lockfile makes pointless (MF-01, MF-05).
 * - dts off: the remote contract is typed in the monorepo (MF-03), not downloaded.
 */
export const federationDefaults = Object.freeze({
  shareStrategy: /** @type {const} */ ('loaded-first'),
  dts: false,
});

/** The shell provides the MF runtime core once (smaller remoteEntry). */
export const hostExperiments = Object.freeze({
  provideExternalRuntime: true,
  optimization: { disableSnapshot: true, target: /** @type {const} */ ('web') },
});

/** Remotes use the runtime core provided by the shell instead of bundling their own. */
export const remoteExperiments = Object.freeze({
  externalRuntime: true,
  optimization: { disableSnapshot: true, target: /** @type {const} */ ('web') },
});

/**
 * Path of a remote inside the one release (MF-04): shell at /, each remote at /remotes/<name>/.
 * @param {string} name
 */
export const remotePublicPath = (name) => `/remotes/${name}/`;
