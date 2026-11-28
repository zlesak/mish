// MF-01 at the source level: every frontend app pins the same exact version of each shared singleton, so the
// shared config built from each app's package.json agrees. The build-manifest check (mf-manifest.json) comes in #18.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { sharedSingletons, singletons } from '@mish/mf-config';
import { describe, expect, it } from 'vitest';
import { inRepo } from './repo';

interface PackageJson {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const frontendApps = readdirSync(inRepo('apps'))
  .filter((dir) => existsSync(inRepo(`apps/${dir}/rsbuild.config.ts`)))
  .map((dir) => JSON.parse(readFileSync(inRepo(`apps/${dir}/package.json`), 'utf8')) as PackageJson);

describe('MF-01 shared singletons', () => {
  it('finds the shell and at least one remote', () => {
    expect(frontendApps.map((p) => p.name)).toEqual(expect.arrayContaining(['@mish/shell', '@mish/models']));
  });

  it.each(frontendApps.map((p) => [p.name, p] as const))('%s pins every singleton exactly', (_name, pkg) => {
    expect(() => sharedSingletons(pkg)).not.toThrow();
  });

  it('all frontend apps share identical singleton versions', () => {
    const versionsOf = (pkg: PackageJson) =>
      Object.fromEntries(Object.values(singletons).map((dep) => [dep, pkg.dependencies?.[dep]]));
    const [first, ...rest] = frontendApps.map(versionsOf);
    for (const other of rest) expect(other).toEqual(first);
  });

  it('rejects an app that does not pin a singleton', () => {
    expect(() => sharedSingletons({ name: 'mutant', dependencies: { react: '^19.2.0' } })).toThrow(/exact dependency/);
  });

  // Workspace packages (@mish/*) are shared without a version check, but an app that does not declare one would bundle
  // its own copy (two i18n instances, MF-01), so a missing declaration still fails.
  it('rejects an app that does not declare an internal singleton', () => {
    const shell = frontendApps.find((p) => p.name === '@mish/shell')!;
    const { '@mish/i18n': _dropped, ...rest } = shell.dependencies ?? {};
    expect(() => sharedSingletons({ name: 'mutant', dependencies: rest })).toThrow(/@mish\/i18n .*workspace:\*/);
    expect(() => sharedSingletons({ name: 'mutant', dependencies: { ...rest, '@mish/i18n': '^0.0.0' } })).toThrow(
      /@mish\/i18n/,
    );
  });

  it('shares an internal singleton declared as workspace:* without a version check', () => {
    const shell = frontendApps.find((p) => p.name === '@mish/shell')!;
    expect(sharedSingletons(shell)['@mish/i18n']).toEqual({ singleton: true, requiredVersion: false });
  });
});
