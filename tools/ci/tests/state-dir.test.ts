// STATE_DIR means the same to every script that reads it: a relative path is taken from the repository root, not from
// the folder the script was started in (e2e/scripts/stack.sh, e2e/lib/stack-env.ts). Run here on copies of the scripts
// in a temporary checkout, with a `docker` that only reports what it was given.
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const repo = path.resolve(import.meta.dirname, '../../..');
let root = '';
let elsewhere = '';

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'state-dir-')));
  elsewhere = path.join(root, 'elsewhere');
  for (const folder of ['elsewhere', 'bin', 'infra/deploy', 'perf/k6']) {
    mkdirSync(path.join(root, folder), { recursive: true });
  }
  for (const file of ['deploy.sh', 'rollback.sh', 'compose.sh', 'lock.sh']) {
    cpSync(path.join(repo, 'infra/deploy', file), path.join(root, 'infra/deploy', file));
  }
  cpSync(path.join(repo, 'perf/k6/bulkhead.sh'), path.join(root, 'perf/k6/bulkhead.sh'));
  writeFileSync(path.join(root, 'infra/staging.env'), '');
  writeFileSync(
    path.join(root, 'bin/docker'),
    '#!/usr/bin/env bash\necho "docker $* CA=${NODE_EXTRA_CA_CERTS:-}" >&2\nexit 1\n',
  );
  chmodSync(path.join(root, 'bin/docker'), 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = (script: string, args: string[], stateDir: string) =>
  spawnSync('bash', [path.join(root, script), ...args], {
    cwd: elsewhere,
    encoding: 'utf8',
    timeout: 20_000,
    env: { ...process.env, PATH: `${path.join(root, 'bin')}:${process.env['PATH']}`, STATE_DIR: stateDir },
  });

describe('a relative STATE_DIR is taken from the repository root', () => {
  it('bulkhead.sh: the certificate of the stack', () => {
    expect(run('perf/k6/bulkhead.sh', [], 'e2e/.stack2').stderr).toContain(`CA=${root}/e2e/.stack2/ca.pem`);
  });

  it('bulkhead.sh: an absolute one is left alone, the default is infra/.deploy', () => {
    expect(run('perf/k6/bulkhead.sh', [], '/abs/state').stderr).toContain('CA=/abs/state/ca.pem');
    expect(run('perf/k6/bulkhead.sh', [], '').stderr).toContain(`CA=${root}/infra/.deploy/ca.pem`);
  });

  it('compose.sh: the env file of the deployed release', () => {
    mkdirSync(path.join(root, 'state'));
    writeFileSync(path.join(root, 'state/release.env'), 'MISH_VERSION=v1\n');
    const { stderr } = run('infra/deploy/compose.sh', ['ps'], 'state');
    const released = /--env-file (\S+release\.env)/.exec(stderr)?.[1] ?? '';
    expect(path.resolve(elsewhere, released)).toBe(path.join(root, 'state/release.env'));
  });

  it.each([
    ['deploy.sh', ['v1']],
    ['rollback.sh', []],
  ])('%s: where the deploy state is written', (script, args) => {
    run(`infra/deploy/${script}`, args, 'state');
    expect(existsSync(path.join(root, 'state'))).toBe(true);
    expect(existsSync(path.join(elsewhere, 'state'))).toBe(false);
  });
});
