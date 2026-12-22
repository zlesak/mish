// MF-01 at the source level: every frontend app pins the same exact version of each shared singleton, so the
// shared config built from each app's package.json agrees. The build-manifest check (mf-manifest.json) comes in #18.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { remoteNames, sharedSingletons, singletons } from '@mish/mf-config';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { inRepo } from '../src/repo';

/** Role literal of every `sharedSingletons(…)` call in a source file (undefined when not a string literal). */
function sharedSingletonsRoles(source: string): (string | undefined)[] {
  const file = ts.createSourceFile('config.ts', source, ts.ScriptTarget.Latest, true);
  const roles: (string | undefined)[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'sharedSingletons') {
      const options = node.arguments[1];
      const role =
        options && ts.isObjectLiteralExpression(options)
          ? options.properties.find(
              (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(file) === 'role',
            )?.initializer
          : undefined;
      roles.push(role && ts.isStringLiteral(role) ? role.text : undefined);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return roles;
}

/**
 * The `import` of the object assigned to `shared['react-router']` in a config source: the string literal, or undefined
 * when it is computed (a path built at build time is absolute, the checkout's directory, #514) or missing.
 */
function routerOverrideImport(source: string): string | undefined {
  const file = ts.createSourceFile('config.ts', source, ts.ScriptTarget.Latest, true);
  let found: string | undefined;
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isElementAccessExpression(node.left) &&
      ts.isStringLiteral(node.left.argumentExpression) &&
      node.left.argumentExpression.text === 'react-router'
    ) {
      let value: ts.Expression = node.right;
      while (ts.isAsExpression(value) || ts.isParenthesizedExpression(value)) value = value.expression;
      if (ts.isObjectLiteralExpression(value)) {
        const prop = value.properties.find(
          (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(file) === 'import',
        );
        if (prop && ts.isStringLiteral(prop.initializer)) found = prop.initializer.text;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

interface PackageJson {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/** The shell's directory: its build context, which the entries it provides are relative to (#514). */
const shellRoot = inRepo('apps/shell');

const frontendApps = readdirSync(inRepo('apps'))
  .filter((dir) => existsSync(inRepo(`apps/${dir}/rsbuild.config.ts`)))
  .map((dir) => JSON.parse(readFileSync(inRepo(`apps/${dir}/package.json`), 'utf8')) as PackageJson);

describe('MF-01 shared singletons', () => {
  it('finds the shell and at least one remote', () => {
    expect(frontendApps.map((p) => p.name)).toEqual(expect.arrayContaining(['@mish/shell', '@mish/models']));
  });

  // MF-04: the release, the shell's remotes and the route checks all come from remoteNames; an app with a Module
  // Federation config that is not listed would be built but never released or mounted.
  it('remoteNames lists exactly the apps with a Module Federation config, shell excluded', () => {
    const dirs = readdirSync(inRepo('apps')).filter((dir) => existsSync(inRepo(`apps/${dir}/rsbuild.config.ts`)));
    const unlisted = (names: readonly string[]) => ({
      notListed: dirs.filter((dir) => dir !== 'shell' && !names.includes(dir)),
      noApp: names.filter((name) => !dirs.includes(name)),
    });
    expect(unlisted(remoteNames)).toEqual({ notListed: [], noApp: [] });
    // mutants of the list itself: a remote app nobody listed, a listed remote without an app
    expect(unlisted(remoteNames.filter((name) => name !== 'chapters')).notListed).toEqual(['chapters']);
    expect(unlisted([...remoteNames, 'neexistuje']).noApp).toEqual(['neexistuje']);
  });

  it.each(frontendApps.map((p) => [p.name, p] as const))('%s pins every singleton exactly', (_name, pkg) => {
    const options =
      pkg.name === '@mish/shell' ? { role: 'host' as const, root: shellRoot } : { role: 'remote' as const };
    expect(() => sharedSingletons(pkg, options)).not.toThrow();
  });

  it('all frontend apps share identical singleton versions', () => {
    const versionsOf = (pkg: PackageJson) =>
      Object.fromEntries(Object.values(singletons).map((dep) => [dep, pkg.dependencies?.[dep]]));
    const [first, ...rest] = frontendApps.map(versionsOf);
    for (const other of rest) expect(other).toEqual(first);
  });

  it('rejects an app that does not pin a singleton', () => {
    expect(() =>
      sharedSingletons({ name: 'mutant', dependencies: { react: '^19.2.0' } }, { role: 'host', root: shellRoot }),
    ).toThrow(/exact dependency/);
  });

  // Workspace packages (@mish/*) are shared without a version check, but an app that does not declare one would bundle
  // its own copy (two i18n instances, MF-01), so a missing declaration still fails.
  it('rejects an app that does not declare an internal singleton', () => {
    const shell = frontendApps.find((p) => p.name === '@mish/shell')!;
    const { '@mish/i18n': _dropped, ...rest } = shell.dependencies ?? {};
    expect(() => sharedSingletons({ name: 'mutant', dependencies: rest }, { role: 'host', root: shellRoot })).toThrow(
      /@mish\/i18n .*workspace:\*/,
    );
    expect(() =>
      sharedSingletons(
        { name: 'mutant', dependencies: { ...rest, '@mish/i18n': '^0.0.0' } },
        { role: 'host', root: shellRoot },
      ),
    ).toThrow(/@mish\/i18n/);
  });

  it('shares an internal singleton declared as workspace:* without a version check', () => {
    const shell = frontendApps.find((p) => p.name === '@mish/shell')!;
    expect(sharedSingletons(shell, { role: 'host', root: shellRoot })['@mish/i18n']).toEqual({
      singleton: true,
      requiredVersion: false,
    });
  });
});

// #19 / MF-01: @mish/ui is shared one entry point at a time. An entry missing from `singletons` would be bundled
// into every remote that imports it (its own React Aria copy, its own toast queue); an extra one would fail the build.
describe('MF-01 @mish/ui entry points', () => {
  const uiVersion = (JSON.parse(readFileSync(inRepo('packages/ui/package.json'), 'utf8')) as { version: string })
    .version;
  const uiExports = Object.keys(
    (JSON.parse(readFileSync(inRepo('packages/ui/package.json'), 'utf8')) as { exports: Record<string, string> })
      .exports,
  );
  const entriesOf = (exportsKeys: string[]) =>
    exportsKeys.filter((key) => !key.endsWith('.css')).map((key) => `@mish/ui/${key.slice(2)}`);
  const sharedUi = (list: Record<string, string>) =>
    Object.entries(list)
      .filter(([, pkg]) => pkg === '@mish/ui')
      .map(([entry]) => entry);
  const mismatch = (exportsKeys: string[], list: Record<string, string>) => {
    const entries = entriesOf(exportsKeys);
    const shared = sharedUi(list);
    return {
      notShared: entries.filter((e) => !shared.includes(e)),
      notExported: shared.filter((e) => !entries.includes(e)),
    };
  };

  it('shares every exported entry point and nothing else', () => {
    expect(uiExports).not.toContain('.');
    expect(mismatch(uiExports, singletons)).toEqual({ notShared: [], notExported: [] });
  });

  it('catches a new component that is exported but not shared (mutant)', () => {
    expect(mismatch([...uiExports, './date-picker'], singletons).notShared).toEqual(['@mish/ui/date-picker']);
    const { '@mish/ui/dialog': _dialog, ...withoutDialog } = singletons;
    expect(mismatch(uiExports, withoutDialog).notShared).toEqual(['@mish/ui/dialog']);
  });

  it('the shell provides every entry by path, remotes only consume them', () => {
    const shell = frontendApps.find((p) => p.name === '@mish/shell')!;
    const models = frontendApps.find((p) => p.name === '@mish/models')!;
    const host = sharedSingletons(shell, { role: 'host', root: shellRoot });
    const remote = sharedSingletons(models, { role: 'remote' });
    for (const entry of entriesOf(uiExports)) {
      expect(host[entry]).toMatchObject({ singleton: true, requiredVersion: false, version: uiVersion });
      const file = (host[entry] as { import?: string }).import ?? '';
      expect(existsSync(path.resolve(shellRoot, file)), `${entry} → ${file}`).toBe(true);
      expect(remote[entry]).toEqual({ singleton: true, requiredVersion: false, import: false });
    }
  });

  // #514: the bundle carries each provided entry's `import` as written. An absolute path put the checkout's directory
  // into the shell's code, so a turbo cache hit from another git worktree returned a bundle a build here does not make.
  it('the shell provides every entry by a path relative to its directory, never an absolute one', () => {
    const shell = frontendApps.find((p) => p.name === '@mish/shell')!;
    const imports = Object.values(sharedSingletons(shell, { role: 'host', root: shellRoot }))
      .map((config) => (config as { import?: false | string }).import)
      .filter((value): value is string => typeof value === 'string');
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((value) => !value.startsWith('./') && !value.startsWith('../'))).toEqual([]);
    expect(imports.filter((value) => value.includes(path.dirname(path.dirname(shellRoot))))).toEqual([]);
  });

  it('the shell’s react-router override is provided by a relative path to its file', () => {
    const value = routerOverrideImport(readFileSync(inRepo('apps/shell/rsbuild.config.ts'), 'utf8'));
    expect(value).toMatch(/^\.\.?\//);
    expect(existsSync(path.resolve(shellRoot, value!)), value).toBe(true);
  });

  it('mutants: an override computed at build time (an absolute path) or pointing nowhere is reported', () => {
    const config = (value: string) => `shared['react-router'] = { ...sharedRouter, import: ${value} } as never;`;
    expect(
      routerOverrideImport(config("fileURLToPath(new URL('./src/shared/react-router.ts', import.meta.url))")),
    ).toBe(undefined);
    expect(routerOverrideImport(config("path.join(import.meta.dirname, 'src/shared/react-router.ts')"))).toBe(
      undefined,
    );
    expect(routerOverrideImport(config("'/abs/apps/shell/src/shared/react-router.ts'"))).not.toMatch(/^\.\.?\//);
    expect(existsSync(path.resolve(shellRoot, routerOverrideImport(config("'./src/shared/router.ts'"))!))).toBe(false);
  });

  it('the host must name its directory (mutant: no root)', () => {
    const shell = frontendApps.find((p) => p.name === '@mish/shell')!;
    const untyped = sharedSingletons as unknown as (pkg: PackageJson, options: object) => unknown;
    expect(() => untyped(shell, { role: 'host' })).toThrow(/root/);
    expect(() => untyped(shell, { role: 'host', root: 'apps/shell' })).toThrow(/root/);
  });

  it('every app config calls sharedSingletons with its role: shell = host, every other app = remote', () => {
    const apps = readdirSync(inRepo('apps')).filter((dir) => existsSync(inRepo(`apps/${dir}/rsbuild.config.ts`)));
    for (const dir of apps) {
      const roles = sharedSingletonsRoles(readFileSync(inRepo(`apps/${dir}/rsbuild.config.ts`), 'utf8'));
      expect(roles, dir).toEqual([dir === 'shell' ? 'host' : 'remote']);
    }
  });

  it('reads the role from the call, not from text (mutants)', () => {
    const call = (args: string) => `const shared = sharedSingletons(${args});\n`;
    expect(sharedSingletonsRoles(call("pkg, { role: 'remote' }"))).toEqual(['remote']);
    // A remote that forgot its role, with the expected text left in a comment (DEVCR-V2 R2-W6-1).
    expect(sharedSingletonsRoles(`// sharedSingletons(pkg, { role: 'remote' })\n${call('pkg')}`)).toEqual([undefined]);
    expect(sharedSingletonsRoles(call("pkg, { role: 'host' }"))).toEqual(['host']);
    expect(sharedSingletonsRoles(call('pkg, options'))).toEqual([undefined]);
  });

  it('requires an explicit role at runtime (a forgotten role must not silently make a remote a provider)', () => {
    const models = frontendApps.find((p) => p.name === '@mish/models')!;
    const untyped = sharedSingletons as unknown as (pkg: PackageJson, options?: object) => unknown;
    expect(() => untyped(models)).toThrow(/role/);
    expect(() => untyped(models, {})).toThrow(/role/);
    expect(() => untyped(models, { role: 'remotee' })).toThrow(/role/);
  });
});

// DEVCR-V5 MAJOR 3: resolving the host's singleton entries (sharedSingletons → resolveWorkspaceEntry) needs every
// workspace singleton whose export points into dist/ to be built. The guards' test task has no ^build (the apps are
// dependencies only to mark the guards affected), so each such package must be an explicit build dependency, or a
// fresh clone (CI runs test before build) fails depending on the task order.
describe('MF-01 guards can resolve every workspace singleton on a fresh clone', () => {
  const builtEntries = (deps: readonly string[]) => {
    const needed = new Set<string>();
    for (const [entry, pkg] of Object.entries(singletons)) {
      if (!pkg.startsWith('@mish/')) continue;
      const manifest = JSON.parse(readFileSync(inRepo(`packages/${pkg.split('/')[1]}/package.json`), 'utf8')) as {
        exports?: Record<string, string | { default?: string }>;
      };
      const sub = entry === pkg ? '.' : `.${entry.slice(pkg.length)}`;
      const target = manifest.exports?.[sub];
      const file = typeof target === 'string' ? target : target?.default;
      if (file?.includes('/dist/')) needed.add(pkg);
    }
    return [...needed].filter((pkg) => !deps.includes(`${pkg}#build`));
  };
  const turbo = () =>
    ts.parseConfigFileTextToJson('turbo.json', readFileSync(inRepo('tools/guards/turbo.json'), 'utf8')).config as {
      tasks: { test?: { dependsOn?: string[] } };
    };

  it('tools/guards/turbo.json: test depends on the build of each singleton package served from dist/', () => {
    expect(builtEntries(turbo().tasks.test?.dependsOn ?? [])).toEqual([]);
  });

  it('mutant: without the explicit dependency @mish/flags is reported', () => {
    expect(builtEntries([])).toContain('@mish/flags');
  });
});
