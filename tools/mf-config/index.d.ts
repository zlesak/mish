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
}
export type SharedSingleton = VersionedSingleton | WorkspaceSingleton;
export declare function sharedSingletons(appPackage: {
  name: string;
  dependencies?: Record<string, string>;
}): Record<string, SharedSingleton>;
export declare const federationDefaults: Readonly<{ shareStrategy: 'loaded-first'; dts: false }>;
export declare const hostExperiments: Readonly<{
  provideExternalRuntime: true;
  optimization: { disableSnapshot: true; target: 'web' };
}>;
export declare const remoteExperiments: Readonly<{
  externalRuntime: true;
  optimization: { disableSnapshot: true; target: 'web' };
}>;
export declare const remotePublicPath: (name: string) => string;
