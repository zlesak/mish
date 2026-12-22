export declare const singletons: Readonly<Record<string, string>>;
/** Third-party singleton: exact version, strictly checked. */
export interface VersionedSingleton {
  singleton: true;
  requiredVersion: string;
  strictVersion: true;
  version: string;
}
/** Workspace package (`@mish/*`, `workspace:*`): same release, no version check. */
export interface WorkspaceSingleton {
  singleton: true;
  requiredVersion: false;
  /** `hostOnly` packages: false in remotes (consume from the shell), a path relative to the host's root in the host. */
  import?: false | string;
  version?: string;
}
export type SharedSingleton = VersionedSingleton | WorkspaceSingleton;
/** Packages only the shell provides; remotes consume them (`import: false`). */
export declare const hostOnly: readonly string[];
export declare function sharedSingletons(
  appPackage: { name: string; dependencies?: Record<string, string> },
  /** Required: the shell is `host` (with `root`, its absolute app directory), every other app `remote`. */
  options: { role: 'host'; root: string } | { role: 'remote'; root?: string },
): Record<string, SharedSingleton>;
/** Shell chunk splitting: all-in-one, except React Aria / @mish/ui code shared by several @mish/ui entries. */
export declare const hostChunkSplit: Readonly<{
  strategy: 'custom';
  splitChunks: {
    chunks: 'async';
    minSize: number;
    cacheGroups: Record<
      string,
      false | { test: RegExp; chunks: 'async'; minChunks: number; reuseExistingChunk: boolean; priority: number }
    >;
  };
}>;
export declare const federationDefaults: Readonly<{ shareStrategy: 'loaded-first'; dts: false }>;
export declare const hostExperiments: Readonly<{
  provideExternalRuntime: true;
  optimization: { disableSnapshot: true; target: 'web' };
}>;
export declare const remoteExperiments: Readonly<{
  externalRuntime: true;
  optimization: { disableSnapshot: true; target: 'web' };
}>;
/** Every remote of the release (apps/<name>), shell excluded. */
export declare const remoteNames: readonly string[];
export declare const remotePublicPath: (name: string) => string;
