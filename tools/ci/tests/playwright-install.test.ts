// tools/ci/playwright-install.sh with a fake `timeout` and `sudo`: a limit, one repetition, and every e2e job uses it.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const script = path.join(root, 'tools/ci/playwright-install.sh');

/** @param failures how many calls of `timeout` fail before one succeeds */
function install(failures: number) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pw-'));
  try {
    const log = path.join(dir, 'log');
    writeFileSync(log, '');
    for (const [name, body] of [
      ['timeout', `echo "timeout $*" >> "${log}"; [ "$(grep -c ^timeout "${log}")" -gt ${failures} ] || exit 124`],
      ['sudo', `echo "sudo $*" >> "${log}"`],
    ] as const) {
      writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(path.join(dir, name), 0o755);
    }
    const run = spawnSync('bash', [script, 'webkit'], {
      env: { PATH: `${dir}:${process.env['PATH']}` },
      encoding: 'utf8',
    });
    return { status: run.status, calls: readFileSync(log, 'utf8').trim().split('\n') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const attempt = 'timeout --kill-after=10 180 pnpm --filter @mish/e2e exec playwright install --with-deps webkit';

describe('playwright-install.sh', () => {
  it('installs once, limited to 3 minutes', () => {
    expect(install(0)).toEqual({ status: 0, calls: [attempt] });
  });

  it('repeats once, after freeing the package lock', () => {
    const run = install(1);
    expect(run.status).toBe(0);
    expect(run.calls).toEqual([attempt, 'sudo pkill -KILL -x apt-get|dpkg', 'sudo dpkg --configure -a', attempt]);
  });

  it('fails after the second attempt', () => {
    const run = install(2);
    expect(run.status).toBe(1);
    expect(run.calls.filter((call) => call === attempt)).toHaveLength(2);
  });

  it('is the only way a workflow installs a browser', () => {
    for (const file of ['e2e.yml', 'engines.yml']) {
      const text = readFileSync(path.join(root, '.github/workflows', file), 'utf8');
      expect(text, file).not.toMatch(/playwright install/);
      expect(text, file).toMatch(/run: tools\/ci\/playwright-install\.sh/);
    }
  });
});
