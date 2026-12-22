// #514: the pieces of `pnpm build:release` that keep a release equal to a fresh build of its checkout are wired in:
// the build-path check runs in runReleaseChecks, and the clean-dists step really removes the app dists.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { remoteNames } from '../index.js';
import { runReleaseChecks } from '../src/release-checks.ts';
import { assembleRelease } from '../src/release-layout.ts';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-wiring-'));
  dirs.push(dir);
  return dir;
};

/** A built shell and models remote that pass every release check; `shellCode` is the shell's entry script. */
function builtRoot(shellCode: string): string {
  const root = tempDir();
  for (const app of ['shell', 'models']) {
    const dist = path.join(root, 'apps', app, 'dist');
    mkdirSync(path.join(dist, 'static/js'), { recursive: true });
    writeFileSync(path.join(dist, 'static/js/index.abc.js'), app === 'shell' ? shellCode : 'remote();\n');
    writeFileSync(path.join(dist, 'mf-manifest.json'), '{"shared":[]}');
    writeFileSync(path.join(dist, 'chunk-map.json'), '{}');
  }
  return root;
}

describe('runReleaseChecks', () => {
  it('passes a release without build paths', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const dir = assembleRelease({
      version: 'v1',
      root: builtRoot('import:"../../packages/ui/src/a.ts"\n'),
      remotes: ['models'],
    });
    expect(runReleaseChecks(dir, ['models'])).toBe(true);
  });

  it('fails a release whose bundle names the directory it was built in (mutant: check not wired)', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const code = 'import:"/home/runner/work/mish/mish/packages/ui/src/entries/app-header.ts"\n';
    const dir = assembleRelease({ version: 'v1', root: builtRoot(code), remotes: ['models'] });
    expect(runReleaseChecks(dir, ['models'])).toBe(false);
    expect(errors.mock.calls.join('\n')).toMatch(/static\/js\/index\.abc\.js contains the build path/);
  });
});

describe('clean-dists.ts (the first step of build:release)', () => {
  it('removes every app dist of the checkout it lives in, nothing else', () => {
    // A copy of the package in a temporary checkout: the script finds the repository root from its own location.
    const root = tempDir();
    const pkg = path.resolve(import.meta.dirname, '..');
    const copy = path.join(root, 'tools/mf-config');
    for (const file of ['package.json', 'index.js']) cpSync(path.join(pkg, file), path.join(copy, file));
    for (const file of readdirSync(path.join(pkg, 'src')).filter((name) => name.endsWith('.ts'))) {
      cpSync(path.join(pkg, 'src', file), path.join(copy, 'src', file));
    }
    const apps = ['shell', ...remoteNames];
    for (const dist of [...apps.map((app) => `apps/${app}/dist`), 'apps/api/dist', 'packages/flags/dist']) {
      mkdirSync(path.join(root, dist, 'static'), { recursive: true });
      writeFileSync(path.join(root, dist, 'static/stale.0ld.js'), 'earlier build\n');
    }
    execFileSync(process.execPath, [path.join(copy, 'src/clean-dists.ts')], { stdio: 'pipe' });
    expect(apps.filter((app) => existsSync(path.join(root, 'apps', app, 'dist')))).toEqual([]);
    expect(existsSync(path.join(root, 'apps/api/dist/static/stale.0ld.js'))).toBe(true);
    expect(existsSync(path.join(root, 'packages/flags/dist/static/stale.0ld.js'))).toBe(true);
  });
});
