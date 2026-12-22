// MF-04: assembling a release must never touch the live one: an existing version is refused, the new one appears
// at once (copied to a temporary directory, then renamed), and `current` switches with one rename (DEVCR-V3 W8 #5).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { assembleRelease, cleanAppDists, metaDirOf, pointCurrentAt, releaseVersion } from '../src/release-layout.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A monorepo root with built apps: shell and one remote, each with a marker file and build metadata. `bigBytes` sizes
 * one static chunk per app (a realistic copy for the layout tests; the switch probe needs only a few bytes).
 */
function fakeRoot(bigBytes = 200_000): string {
  const root = mkdtempSync(path.join(tmpdir(), 'release-'));
  dirs.push(root);
  for (const app of ['shell', 'models']) {
    const dist = path.join(root, 'apps', app, 'dist');
    mkdirSync(path.join(dist, 'static'), { recursive: true });
    writeFileSync(path.join(dist, app === 'shell' ? 'index.html' : 'remoteEntry.js'), `${app}\n`);
    writeFileSync(path.join(dist, 'static', 'big.js'), 'x'.repeat(bigBytes));
    writeFileSync(path.join(dist, 'mf-manifest.json'), '{"shared":[]}');
    writeFileSync(path.join(dist, 'chunk-map.json'), '{}');
    writeFileSync(path.join(dist, 'mf-stats.json'), '{}');
  }
  return root;
}
const assemble = (root: string, version: string) => assembleRelease({ version, root, remotes: ['models'] });

// #514: a turbo cache hit restores the cached dist over the old one and deletes nothing; a file of an earlier build of
// another commit (a chunk with another hash) stayed and was released with the restored ones.
describe('app dists before a release build', () => {
  it('removes the shell and every remote dist, nothing else', () => {
    const root = fakeRoot();
    for (const other of ['apps/api/dist', 'packages/flags/dist']) {
      mkdirSync(path.join(root, other), { recursive: true });
      writeFileSync(path.join(root, other, 'index.js'), 'kept\n');
    }
    const removed = cleanAppDists({ root, remotes: ['models'] });
    expect(removed.map((dist) => path.relative(root, dist))).toEqual(['apps/shell/dist', 'apps/models/dist']);
    expect(existsSync(path.join(root, 'apps/shell/dist'))).toBe(false);
    expect(existsSync(path.join(root, 'apps/models/dist'))).toBe(false);
    expect(existsSync(path.join(root, 'apps/api/dist/index.js'))).toBe(true);
    expect(existsSync(path.join(root, 'packages/flags/dist/index.js'))).toBe(true);
    // A second run (nothing to remove) is no error.
    expect(() => cleanAppDists({ root, remotes: ['models'] })).not.toThrow();
  });

  it('mutant: without the cleanup a stale chunk of an earlier build is released', () => {
    const root = fakeRoot();
    writeFileSync(path.join(root, 'apps/models/dist/static/stale.0ld.js'), 'earlier build\n');
    expect(existsSync(path.join(assemble(root, 'v1'), 'remotes/models/static/stale.0ld.js'))).toBe(true);
  });
});

describe('release assembly', () => {
  it('lays out shell and remotes, keeps build metadata out of the served directory, points current at it', () => {
    const root = fakeRoot();
    const dir = assemble(root, 'v1');
    expect(readFileSync(path.join(dir, 'index.html'), 'utf8')).toBe('shell\n');
    expect(readFileSync(path.join(dir, 'remotes/models/remoteEntry.js'), 'utf8')).toBe('models\n');
    expect(existsSync(path.join(dir, 'remotes/models/mf-manifest.json'))).toBe(true);
    for (const meta of ['chunk-map.json', 'mf-stats.json']) {
      expect(existsSync(path.join(dir, meta))).toBe(false);
      expect(existsSync(path.join(dir, 'remotes/models', meta))).toBe(false);
    }
    expect(metaDirOf(path.join(root, 'release/current'))).toBe(realpathSync(path.join(root, 'release/meta/v1')));
    expect(existsSync(path.join(root, 'release/meta/v1/remotes/models/chunk-map.json'))).toBe(true);
    expect(readFileSync(path.join(root, 'release/current/index.html'), 'utf8')).toBe('shell\n');
  });

  // W11: the deploy compares release.json `commit` with the SHA it deployed (infra/deploy/verify.sh).
  it('release.json names the version, the remotes and the full commit it was built from', () => {
    const root = fakeRoot();
    const commit = '2bd33ca0123456789abcdef0123456789abcdef0';
    const dir = assembleRelease({ version: 'v1', root, remotes: ['models'], commit });
    expect(JSON.parse(readFileSync(path.join(dir, 'release.json'), 'utf8'))).toEqual({
      version: 'v1',
      commit,
      remotes: ['models'],
    });
  });

  it('refuses a commit that is not a full git SHA', () => {
    expect(() => assembleRelease({ version: 'v1', root: fakeRoot(), remotes: ['models'], commit: 'abc1234' })).toThrow(
      /commit/,
    );
  });

  it('refuses to overwrite an existing version and leaves it untouched', () => {
    const root = fakeRoot();
    assemble(root, 'v1');
    writeFileSync(path.join(root, 'apps/shell/dist/index.html'), 'changed\n');
    expect(() => assemble(root, 'v1')).toThrow(/already exists/);
    expect(readFileSync(path.join(root, 'release/v1/index.html'), 'utf8')).toBe('shell\n');
  });

  it('leaves no partial version or temporary entry behind, also when assembly fails', () => {
    const root = fakeRoot();
    assemble(root, 'v1');
    rmSync(path.join(root, 'apps/models/dist'), { recursive: true });
    expect(() => assemble(root, 'v2')).toThrow(/missing/);
    expect(readdirSync(path.join(root, 'release')).sort()).toEqual(['current', 'meta', 'v1']);
    expect(readFileSync(path.join(root, 'release/current/index.html'), 'utf8')).toBe('shell\n');
  });

  it('an orphan meta/<version> left by a failed assembly does not block the retry (only the release counts)', () => {
    const root = fakeRoot();
    mkdirSync(path.join(root, 'release/meta/v1/remotes/models'), { recursive: true });
    writeFileSync(path.join(root, 'release/meta/v1/stale.json'), '{}');
    expect(() => assemble(root, 'v1')).not.toThrow();
    expect(existsSync(path.join(root, 'release/meta/v1/stale.json'))).toBe(false);
    expect(existsSync(path.join(root, 'release/meta/v1/remotes/models/chunk-map.json'))).toBe(true);
  });

  // Under a loaded gate the old form (30 full assemblies racing a busy-looping thread) ran past the test timeout
  // (M2-14b: on a CPU-saturated Mac one tiny assembly took 0.6–7.6 s). The property is about the switch of `current`,
  // which assembleRelease does through pointCurrentAt (first test), so the probe watches that step alone between two
  // assembled versions: cheap, and the probe thread says when it is really probing (switches done before it started
  // would prove nothing).
  it('current never disappears while versions are switched (probe from another thread)', async () => {
    const root = fakeRoot(16);
    assemble(root, 'v0');
    assemble(root, 'v1');
    const out = path.join(root, 'release');
    const probe = path.join(out, 'current/remotes/models/remoteEntry.js');
    const stop = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(
      `const { workerData, parentPort } = require('node:worker_threads');
       const { existsSync } = require('node:fs');
       const stop = new Int32Array(workerData.stop);
       let ok = 0, missing = 0;
       if (existsSync(workerData.probe)) ok++; else missing++;
       parentPort.postMessage('probing');
       while (Atomics.load(stop, 0) === 0) existsSync(workerData.probe) ? ok++ : missing++;
       parentPort.postMessage({ ok, missing });`,
      { eval: true, workerData: { probe, stop: stop.buffer } },
    );
    const messages: unknown[] = [];
    let wake = () => {};
    worker.on('message', (message: unknown) => {
      messages.push(message);
      wake();
    });
    const next = async () => {
      while (messages.length === 0) await new Promise<void>((resolve) => (wake = resolve));
      return messages.shift();
    };
    expect(await next()).toBe('probing');
    for (let i = 0; i < 20; i++) pointCurrentAt(out, `v${i % 2}`);
    Atomics.store(stop, 0, 1);
    const { ok, missing } = (await next()) as { ok: number; missing: number };
    await worker.terminate();
    expect(ok).toBeGreaterThan(0);
    expect(missing).toBe(0);
    expect(readdirSync(out).filter((entry) => entry.startsWith('.current-'))).toEqual([]);
  });

  it('names a version by day and commit', () => {
    expect(releaseVersion(new Date('2026-12-01T10:00:00Z'), 'abc1234def')).toBe('2026.12.01-abc1234');
  });
});
