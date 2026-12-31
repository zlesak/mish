// tools/ci/playwright-install.sh with a fake `timeout`, `sudo` and `pnpm`: limits, one repetition on another mirror, and
// every e2e job uses it.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const script = path.join(root, 'tools/ci/playwright-install.sh');

// The apt mirror list of a GitHub runner (actions/runner-images, configure-apt-sources.sh).
const runnerMirrors = [
  'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1',
  'https://archive.ubuntu.com/ubuntu/\tpriority:2',
  'https://security.ubuntu.com/ubuntu/\tpriority:3',
  '',
].join('\n');
const demoted = runnerMirrors.replace('priority:1', 'priority:9');

/** Runs the script with the given fake commands in front of PATH; `$FAKE` is their directory. */
function run(fakes: Record<string, string>, mirrors: string | null) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pw-'));
  try {
    const at = (name: string) => path.join(dir, name);
    writeFileSync(at('log'), '');
    if (mirrors !== null) writeFileSync(at('mirrors'), mirrors);
    for (const [name, body] of Object.entries(fakes)) {
      writeFileSync(at(name), `#!/bin/sh\n${body}\n`);
      chmodSync(at(name), 0o755);
    }
    const result = spawnSync('bash', [script, 'webkit'], {
      env: {
        PATH: `${dir}:${process.env['PATH']}`,
        FAKE: dir,
        APT_MIRRORS: at('mirrors'),
        GITHUB_STEP_SUMMARY: at('summary'),
      },
      encoding: 'utf8',
      timeout: 20_000,
    });
    const read = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8') : null);
    return {
      status: result.status,
      output: result.stdout,
      calls: (read('log') ?? '').trim().split('\n'),
      mirrors: read('mirrors'),
      summary: read('summary'),
      archives: [read('a.deb'), read('b.deb')],
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `sudo` only records the call; `tee` is let through, it writes the mirror list of the test. */
const sudo = 'echo "sudo $*" >> "$FAKE/log"; [ "$1" != tee ] || exec "$@"';

/** @param failures how many calls of `timeout` fail before one succeeds */
function install(failures: number, mirrors: string | null = runnerMirrors) {
  const timeout = `echo "timeout $*" >> "$FAKE/log"; [ "$(grep -c ^timeout "$FAKE/log")" -gt ${failures} ] || exit 124`;
  return run({ timeout, sudo }, mirrors);
}

const command = 'pnpm --filter @mish/e2e exec playwright install --with-deps webkit';
const first = `timeout --kill-after=10 180 ${command}`;
const second = `timeout --kill-after=10 420 ${command}`;
const cleanup = ['sudo pkill -KILL -x apt-get|dpkg', 'sudo timeout --kill-after=10 60 dpkg --configure -a'];

describe('playwright-install.sh', () => {
  it('installs once, limited to 3 minutes, and leaves the mirrors alone', () => {
    const done = install(0);
    expect(done.status).toBe(0);
    expect(done.calls).toEqual([first]);
    expect(done.mirrors).toBe(runnerMirrors);
    expect(done.summary).toBeNull();
  });

  it('repeats once with 7 minutes, after freeing the package lock and putting the first mirror last', () => {
    const done = install(1);
    expect(done.status).toBe(0);
    expect(done.calls).toEqual([first, ...cleanup, expect.stringMatching(/^sudo tee /), second]);
    expect(done.mirrors).toBe(demoted);
    expect(done.summary).toBeNull();
  });

  it.each([
    ['there is no mirror list', null],
    ['the list names no other archive', 'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n'],
  ])('keeps the mirrors when %s', (_, mirrors) => {
    const done = install(1, mirrors);
    expect(done.calls).toEqual([first, ...cleanup, second]);
    expect(done.mirrors).toBe(mirrors);
  });

  it('says in the log and the step summary that the browser was not installed', () => {
    const done = install(2);
    expect(done.status).toBe(1);
    expect(done.calls.filter((call) => call.startsWith('timeout'))).toEqual([first, second]);
    expect(done.output).toContain('::error title=Playwright browser not installed::webkit');
    expect(done.summary).toContain('Playwright browser not installed: webkit');
  });

  it('goes on with the archives of an attempt cut in the middle of a download', () => {
    // `timeout` cuts its command after a second, whatever the limit.
    const timeout = 'shift 2; "$@" & child=$!; (sleep 1; kill -KILL $child) >/dev/null 2>&1 & wait $child';
    // `pnpm` stands for playwright's apt-get: one archive done and a partial one from the slow mirror, then the rest.
    const pnpm = `cd "$FAKE"
if grep -q 'azure.*priority:1' "$APT_MIRRORS"; then
  echo whole > a.deb; printf ha > b.partial; exec sleep 10
fi
[ -f a.deb ] && [ "$(cat b.partial)" = ha ] || exit 1
echo lf >> b.partial; mv b.partial b.deb`;
    const done = run({ timeout, sudo, pnpm }, runnerMirrors);
    expect(done.status).toBe(0);
    expect(done.archives).toEqual(['whole\n', 'half\n']);
  });

  it('is the only way a workflow installs a browser', () => {
    for (const file of ['e2e.yml', 'engines.yml']) {
      const text = readFileSync(path.join(root, '.github/workflows', file), 'utf8');
      expect(text, file).not.toMatch(/playwright install/);
      expect(text, file).toMatch(/run: tools\/ci\/playwright-install\.sh/);
    }
  });
});
