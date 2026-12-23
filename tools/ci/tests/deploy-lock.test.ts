// infra/deploy/lock.sh: one deploy or rollback at a time per stack (DEVCR-V4 r2-m2). Sourced by deploy.sh; exercised
// here with bash against a temporary state directory.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const lib = path.resolve(import.meta.dirname, '../../../infra/deploy/lock.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const stateDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'deploy-lock-'));
  dirs.push(dir);
  return dir;
};
/** Runs `script` in bash with lock.sh sourced and STATE_DIR set. */
const bash = (state: string, script: string) =>
  spawnSync('bash', ['-c', 'set -euo pipefail; . "$LIB"; eval "$SCRIPT"'], {
    encoding: 'utf8',
    env: { ...process.env, STATE_DIR: state, LIB: lib, SCRIPT: script },
  });

describe('deploy lock', () => {
  it('a second run fails fast and names the holder while the first one holds the lock', async () => {
    const state = stateDir();
    const holder = spawn('bash', ['-c', '. "$LIB"; take_deploy_lock "deploy.sh v1"; echo taken; sleep 5'], {
      env: { ...process.env, STATE_DIR: state, LIB: lib },
    });
    await new Promise<void>((resolve) => holder.stdout.on('data', () => resolve()));
    const started = Date.now();
    const second = bash(state, 'take_deploy_lock "rollback.sh"; echo SHOULD-NOT-GET-HERE');
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(second.status).not.toBe(0);
    expect(second.stdout).not.toMatch(/SHOULD-NOT/);
    expect(second.stderr).toMatch(new RegExp(`another deploy is running: pid ${holder.pid}.*deploy\\.sh v1`));
    holder.kill('SIGKILL');
  });

  it('releases the lock when the holder exits, also on failure', () => {
    const state = stateDir();
    expect(bash(state, 'take_deploy_lock "deploy.sh v1"; false').status).not.toBe(0);
    expect(existsSync(path.join(state, 'deploy.lock'))).toBe(false);
    expect(bash(state, 'take_deploy_lock "deploy.sh v2"; echo ok').stdout.trim()).toBe('ok');
    expect(existsSync(path.join(state, 'deploy.lock'))).toBe(false);
  });

  it('takes over a stale lock whose holder no longer runs (killed with SIGKILL, host rebooted)', () => {
    const state = stateDir();
    mkdirSync(path.join(state, 'deploy.lock'));
    // A pid that does not exist: the highest possible one is far above anything running in a test.
    writeFileSync(path.join(state, 'deploy.lock', 'owner'), '4194303 2026-11-28T00:00:00Z deploy.sh old\n');
    const r = bash(state, 'take_deploy_lock "deploy.sh v2"; echo ok');
    expect(r.stdout.trim()).toBe('ok');
    expect(r.stderr).toMatch(/stale deploy lock.*4194303/);
  });

  it('a lock directory without an owner file (holder died while taking it) is stale too', () => {
    const state = stateDir();
    mkdirSync(path.join(state, 'deploy.lock'));
    expect(bash(state, 'take_deploy_lock "deploy.sh v2"; echo ok').stdout.trim()).toBe('ok');
  });

  it('rollback.sh holds the lock and execs deploy.sh (same pid), which keeps it and releases it at the end', () => {
    const state = stateDir();
    const r = bash(
      state,
      `take_deploy_lock "rollback.sh"; exec bash -c '. "$0"; take_deploy_lock deploy.sh; echo child-ok' "${lib}"`,
    );
    expect(r.stdout.trim()).toBe('child-ok');
    expect(existsSync(path.join(state, 'deploy.lock'))).toBe(false);
  });
});
