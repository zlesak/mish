// infra/deploy/release-volume.mjs: the tool in the mish-web image that installs a frontend release into the releases
// volume and switches nginx's `current` symlink (W11, MF-04). Runs here against temporary directories.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tool = path.resolve(import.meta.dirname, '../../../infra/deploy/release-volume.mjs');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const sha = (n: number) => String(n).repeat(40).slice(0, 40);

/** The /release directory of a mish-web image of `version`, and an empty releases volume. */
function setup(versions: string[]) {
  const root = mkdtempSync(path.join(tmpdir(), 'release-volume-'));
  dirs.push(root);
  const images = Object.fromEntries(
    versions.map((version, i) => {
      const src = path.join(root, 'images', version);
      mkdirSync(path.join(src, version, 'remotes/models'), { recursive: true });
      mkdirSync(path.join(src, 'meta', version), { recursive: true });
      writeFileSync(path.join(src, version, 'index.html'), `${version}\n`);
      writeFileSync(path.join(src, version, 'remotes/models/remoteEntry.js'), `${version}\n`);
      writeFileSync(
        path.join(src, version, 'release.json'),
        JSON.stringify({ version, commit: sha(i + 1), remotes: ['models'] }),
      );
      writeFileSync(path.join(src, 'meta', version, 'chunk-map.json'), '{}');
      return [version, src];
    }),
  );
  const volume = path.join(root, 'volume');
  mkdirSync(volume);
  const run = (version: string, ...args: string[]) =>
    spawnSync(process.execPath, [tool, ...args], {
      encoding: 'utf8',
      env: { ...process.env, RELEASES_DIR: volume, RELEASE_SRC: images[version], RELEASE_VERSION: version },
    });
  const ok = (version: string, ...args: string[]) => {
    const r = run(version, ...args);
    if (r.status !== 0) throw new Error(`${args.join(' ')} → ${r.status}: ${r.stderr}`);
    return r.stdout.trim();
  };
  return { volume, run, ok };
}

describe('release-volume install', () => {
  it('copies the image release and its metadata into the volume without switching current', () => {
    const { volume, ok } = setup(['v1']);
    ok('v1', 'install');
    expect(readFileSync(path.join(volume, 'v1/index.html'), 'utf8')).toBe('v1\n');
    expect(existsSync(path.join(volume, 'meta/v1/chunk-map.json'))).toBe(true);
    expect(existsSync(path.join(volume, 'current'))).toBe(false);
    expect(readdirSync(volume).filter((f) => f.startsWith('.'))).toEqual([]);
  });

  it('is idempotent for the same release and refuses a different one under the same version', () => {
    const { volume, ok, run } = setup(['v1']);
    ok('v1', 'install');
    expect(ok('v1', 'install')).toMatch(/already installed/);
    writeFileSync(path.join(volume, 'v1/release.json'), '{"version":"v1","commit":"other"}');
    const r = run('v1', 'install');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/differs/);
  });

  it('refuses names that could escape the volume or clash with its own entries', () => {
    for (const bad of ['current', 'meta', '../x', '.hidden', 'deployments.log']) {
      const { volume, run } = setup(['v1']);
      // Each name looks like an installed release, so only the name check can refuse it.
      mkdirSync(path.join(volume, bad), { recursive: true });
      writeFileSync(path.join(volume, bad, 'release.json'), '{}');
      expect(run('v1', 'switch', bad).status).not.toBe(0);
    }
  });
});

describe('release-volume switch and rollback', () => {
  it('points current at an installed release with one rename and records the deployment', () => {
    const { volume, ok } = setup(['v1']);
    ok('v1', 'install');
    ok('v1', 'switch', 'v1');
    expect(lstatSync(path.join(volume, 'current')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(path.join(volume, 'current'))).toBe('v1');
    expect(readFileSync(path.join(volume, 'current/index.html'), 'utf8')).toBe('v1\n');
    expect(ok('v1', 'current')).toBe('v1');
    expect(readdirSync(volume).filter((f) => f.startsWith('.'))).toEqual([]);
  });

  it('refuses to switch to a version that is not installed and keeps current', () => {
    const { volume, ok, run } = setup(['v1']);
    ok('v1', 'install');
    ok('v1', 'switch', 'v1');
    expect(run('v1', 'switch', 'v9').status).not.toBe(0);
    expect(readlinkSync(path.join(volume, 'current'))).toBe('v1');
  });

  it('previous = the release deployed before the current one; a rollback pops it, so two rollbacks go two back', () => {
    const { ok } = setup(['v1', 'v2', 'v3']);
    for (const v of ['v1', 'v2', 'v3']) {
      ok(v, 'install');
      ok(v, 'switch', v);
    }
    expect(ok('v3', 'previous')).toBe('v2');
    ok('v3', 'switch', 'v2', '--rollback');
    expect(ok('v3', 'current')).toBe('v2');
    expect(ok('v3', 'previous')).toBe('v1');
    ok('v3', 'switch', 'v1', '--rollback');
    expect(ok('v3', 'previous')).toBe('');
  });

  // DEVCR-V4 m2: after a rollback whose app part failed or was interrupted, the frontend is already back but the app is
  // not; running rollback.sh again must finish that rollback, not go one more release back.
  it('plan-rollback: app = frontend → roll back to the previous release', () => {
    const { ok } = setup(['v1', 'v2', 'v3']);
    for (const v of ['v1', 'v2', 'v3']) {
      ok(v, 'install');
      ok(v, 'switch', v);
    }
    expect(ok('v3', 'plan-rollback', 'v3')).toBe('rollback v2');
  });

  it('plan-rollback: frontend already rolled back but the app is not → finish at the frontend release', () => {
    const { ok } = setup(['v1', 'v2', 'v3']);
    for (const v of ['v1', 'v2', 'v3']) {
      ok(v, 'install');
      ok(v, 'switch', v);
    }
    ok('v3', 'switch', 'v2', '--rollback');
    // The app is still v3 (recorded by deploy.sh), the frontend v2: finish, do not pop v1.
    expect(ok('v3', 'plan-rollback', 'v3')).toBe('finish v2');
    expect(ok('v3', 'plan-rollback', 'v3')).toBe('finish v2');
    expect(ok('v3', 'previous')).toBe('v1');
  });

  it('plan-rollback: an interrupted deploy (app new, frontend still old) is finished at the frontend release too', () => {
    const { ok } = setup(['v1', 'v2']);
    ok('v1', 'install');
    ok('v1', 'switch', 'v1');
    expect(ok('v1', 'plan-rollback', 'v2')).toBe('finish v1');
  });

  it('plan-rollback: nothing earlier recorded → fails with a message', () => {
    const { ok, run } = setup(['v1']);
    ok('v1', 'install');
    ok('v1', 'switch', 'v1');
    const r = run('v1', 'plan-rollback', 'v1');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/no earlier release/);
  });

  it('a rollback must target exactly the previous release', () => {
    const { ok, run } = setup(['v1', 'v2', 'v3']);
    for (const v of ['v1', 'v2', 'v3']) {
      ok(v, 'install');
      ok(v, 'switch', v);
    }
    expect(run('v3', 'switch', 'v1', '--rollback').status).not.toBe(0);
    expect(ok('v3', 'current')).toBe('v3');
  });

  it('redeploying the current release records nothing new', () => {
    const { ok } = setup(['v1', 'v2']);
    for (const v of ['v1', 'v2']) {
      ok(v, 'install');
      ok(v, 'switch', v);
    }
    ok('v2', 'switch', 'v2');
    expect(ok('v2', 'previous')).toBe('v1');
  });

  it('the switch is atomic: current is always a valid release while switching back and forth', () => {
    const { volume, ok } = setup(['v1', 'v2']);
    for (const v of ['v1', 'v2']) {
      ok(v, 'install');
      ok(v, 'switch', v);
    }
    // A reader in another process polls current/index.html while 20 switches run; it must never miss the file.
    const reader = `
      const fs = require('node:fs'); let misses = 0; const end = Date.now() + 1500;
      while (Date.now() < end) { try { fs.readFileSync(process.argv[1] + '/current/index.html'); } catch { misses++; } }
      console.log(misses);`;
    const concurrent = execFileSync(
      process.execPath,
      [
        '-e',
        `
        const { spawn, spawnSync } = require('node:child_process');
        const reader = spawn(process.execPath, ['-e', ${JSON.stringify(reader)}, ${JSON.stringify(volume)}]);
        let out = ''; reader.stdout.on('data', (d) => (out += d));
        for (let i = 0; i < 20; i++) {
          const v = i % 2 ? 'v2' : 'v1';
          spawnSync(process.execPath, [${JSON.stringify(tool)}, 'switch', v], {
            env: { ...process.env, RELEASES_DIR: ${JSON.stringify(volume)} } });
        }
        reader.on('exit', () => console.log(out.trim()));`,
      ],
      { encoding: 'utf8', timeout: 30_000 },
    );
    expect(concurrent.trim()).toBe('0');
  });
});
