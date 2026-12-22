// #514: a release built from the turbo cache must be the one a fresh build of this checkout makes. Two ways it was not:
// - turbo shares one cache between all git worktrees, but the app bundles depend on the checkout's directory (Module
//   Federation names modules by absolute paths, the module and chunk ids are hashed from them), which no cache key
//   holds: a hit returned a build made in another worktree. build:release uses a cache directory of its own checkout
//   (.turbo/release-cache: no other worktree writes there) and never a remote cache (--cache=local:rw).
// - a cache hit restores the cached files over apps/<app>/dist and deletes nothing, so a chunk of an earlier build of
//   another commit stayed there and was released too. build:release removes the app dists before the turbo build.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

const CLEAN = 'node tools/mf-config/src/clean-dists.ts';
// Not .turbo/cache: in the main checkout that is the cache every linked worktree shares.
const OWN_CACHE = '--cache-dir=.turbo/release-cache';
// Local cache only: a remote cache (none is configured today) would serve bundles built on other machines' paths.
const LOCAL_ONLY = '--cache=local:rw';

const releaseScript = (): string =>
  (JSON.parse(readFileSync(inRepo('package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts[
    'build:release'
  ] ?? '';

/** What makes a build:release command depend on the cache of another checkout or on an earlier build. */
function releaseProblems(script: string): string[] {
  const steps = script.split('&&').map((step) => step.trim());
  const build = steps.findIndex((step) => step.startsWith('turbo run build'));
  if (build < 0) return ['no turbo build step'];
  const problems: string[] = [];
  const clean = steps.indexOf(CLEAN);
  if (clean < 0) problems.push('the app dists are not removed before the turbo build');
  else if (clean > build) problems.push('the app dists are removed after the turbo build');
  const flags = steps[build]!.split(/\s+/);
  if (!flags.includes(OWN_CACHE)) problems.push('the turbo build does not use the checkout’s cache');
  if (!flags.includes(LOCAL_ONLY) || flags.some((flag) => /^--(remote-only|remote-cache-read-only)\b/.test(flag))) {
    problems.push('the turbo build may use a remote cache');
  }
  return problems;
}

describe('#514: build:release holds only what this checkout builds for this commit', () => {
  it('removes the app dists, then builds with the checkout’s own local turbo cache only', () => {
    expect(existsSync(inRepo('tools/mf-config/src/clean-dists.ts'))).toBe(true);
    expect(releaseProblems(releaseScript())).toEqual([]);
  });

  it('mutants: no cleanup, a cleanup after the build, the shared cache or an absolute cache directory', () => {
    const script = releaseScript();
    expect(releaseProblems(script.replace(`${CLEAN} && `, ''))).toEqual([
      'the app dists are not removed before the turbo build',
    ]);
    const [, build, ...rest] = script.split(' && ');
    expect(releaseProblems([build, CLEAN, ...rest].join(' && '))).toEqual([
      'the app dists are removed after the turbo build',
    ]);
    expect(releaseProblems(script.replace(` ${OWN_CACHE}`, ''))).toEqual([
      'the turbo build does not use the checkout’s cache',
    ]);
    expect(releaseProblems(script.replace(` ${LOCAL_ONLY}`, ''))).toEqual(['the turbo build may use a remote cache']);
    for (const remote of ['--cache=local:rw,remote:rw', '--cache=remote:rw']) {
      expect(releaseProblems(script.replace(LOCAL_ONLY, remote))).toEqual(['the turbo build may use a remote cache']);
    }
    expect(releaseProblems(script.replace(LOCAL_ONLY, `${LOCAL_ONLY} --remote-only`))).toEqual([
      'the turbo build may use a remote cache',
    ]);
    for (const shared of ['--cache-dir=.turbo/cache', '--cache-dir=/Users/me/repo/.turbo/release-cache']) {
      expect(releaseProblems(script.replace(OWN_CACHE, shared))).toEqual([
        'the turbo build does not use the checkout’s cache',
      ]);
    }
  });
});
