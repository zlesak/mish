// #304: a clamd killed inside its container (kernel OOM) left the container "running" and unhealthy for 18 h, and
// `verify.sh` printed VERIFY OK. Static checks of the wiring (compose, verify.sh) plus a behavioural test of
// infra/clamd/supervise.sh against a fake /init on Linux (CI); the live counterpart is in docs/runbooks/deploy.md.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const supervise = path.join(root, 'infra/clamd/supervise.sh');

interface Service {
  restart?: string;
  entrypoint?: string[];
  volumes?: string[];
  healthcheck?: { test?: string[] };
}
const compose = parseDocument(read('infra/compose.yaml')).toJS() as { services: Record<string, Service> };
const clamd = compose.services.clamd!;

describe('clamd service wiring', () => {
  it('has a healthcheck and a restart policy, and runs the supervisor as its entrypoint', () => {
    expect(clamd.healthcheck?.test).toContain('clamdcheck.sh');
    expect(clamd.restart).toBe('unless-stopped');
    expect(clamd.entrypoint).toEqual(['/bin/bash', '/usr/local/bin/clamd-supervise.sh']);
  });

  it('mounts the supervisor read-only from infra/clamd/supervise.sh', () => {
    expect(clamd.volumes).toContain('./clamd/supervise.sh:/usr/local/bin/clamd-supervise.sh:ro');
  });
});

describe('verify.sh', () => {
  const verify = read('infra/deploy/verify.sh');

  it('runs the health wait before it inspects the process trees', () => {
    expect(verify).toMatch(/^wait_services_healthy$/m);
    expect(verify.indexOf('\nwait_services_healthy')).toBeLessThan(verify.indexOf('for service in $SERVICES'));
  });

  it('allows exactly the image tail and the exact clamd supervisor command as root in clamd, nothing else', () => {
    const fn = /root_exception\(\)[\s\S]*?\n\}/.exec(verify)![0];
    expect(fn).toContain('"$2" == "/bin/bash /usr/local/bin/clamd-supervise.sh"');
    expect([...fn.matchAll(/^\s*(\w+)\) /gm)].map((m) => m[1])).toEqual(['clamd']);
  });
});

describe('verify-lib.sh wait_services_healthy (stub compose and docker)', () => {
  const lib = path.join(root, 'infra/deploy/verify-lib.sh');
  const config = JSON.stringify({
    services: {
      nginx: { healthcheck: { test: ['CMD', 'x'] } },
      clamd: { healthcheck: { test: ['CMD', 'clamdcheck.sh'] } },
      init: { restart: 'no' },
    },
  });

  /** clamdState: what `docker inspect` says for the clamd container; nginx is always healthy. */
  function run(clamdState: string, libFile = lib) {
    const harness = `
      dc() { case "$1" in config) echo '${config}';; ps) echo "cid-$3";; esac; }
      docker() { case "$*" in *cid-clamd*) echo '${clamdState}';; *) echo 'running healthy';; esac; }
      HEALTH_WAIT_S=0
      . "$LIB"
      wait_services_healthy
      exit "$FAILED"`;
    const r = spawnSync('bash', ['-c', harness], { encoding: 'utf8', env: { ...process.env, LIB: libFile } });
    return { code: r.status, out: r.stdout + r.stderr };
  }

  it('fails and names clamd when it is unhealthy', () => {
    const r = run('running unhealthy');
    expect(r.out).toContain('FAIL  service clamd is healthy (running unhealthy)');
    expect(r.out).toContain('ok    service nginx is healthy (running healthy)');
    expect(r.code).toBe(1);
  });

  it('passes when every service with a healthcheck is healthy', () => {
    const r = run('running healthy');
    expect(r.out).toContain('ok    service clamd is healthy (running healthy)');
    expect(r.out).not.toContain('FAIL');
    expect(r.code).toBe(0);
  });

  it('fails a service that is not running at all', () => {
    expect(run('exited unhealthy').out).toContain('FAIL  service clamd is healthy (exited unhealthy)');
  });

  describe.each([
    [
      'health_of always says healthy',
      (t: string) => t.replace(/^health_of\(\) \{.*$/m, "health_of() { echo 'running healthy'; }"),
    ],
    ['only nginx is selected', (t: string) => t.replace("| .key'", '| select(.key == "nginx") | .key\'')],
  ])('mutant: %s', (_name, mutate) => {
    it('is caught by the unhealthy-clamd case', () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'verify-mutant-'));
      try {
        const mutant = path.join(dir, 'verify-lib.sh');
        const mutated = mutate(readFileSync(lib, 'utf8'));
        expect(mutated).not.toBe(readFileSync(lib, 'utf8'));
        writeFileSync(mutant, mutated);
        const r = run('running unhealthy', mutant);
        expect(r.out.includes('FAIL  service clamd is healthy (running unhealthy)') && r.code === 1).toBe(false);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

describe('verify-lib.sh init_running (tree lines are "pid uid args")', () => {
  const lib = path.join(root, 'infra/deploy/verify-lib.sh');
  const running = (tree: string, libFile = lib) =>
    spawnSync('bash', ['-c', '. "$LIB"; init_running <<<"$TREE"'], {
      encoding: 'utf8',
      env: { ...process.env, LIB: libFile, TREE: tree },
    }).status === 0;
  const starting = '1 0 /bin/bash /usr/local/bin/clamd-supervise.sh\n7 0 sh /init\n9 1000 clamd --foreground';
  const settled = '1 0 /bin/bash /usr/local/bin/clamd-supervise.sh\n7 0 tail -f /dev/null\n9 1000 clamd --foreground';

  it('reports starting while sh /init is in the tree, not after', () => {
    expect(running(starting)).toBe(true);
    expect(running(settled)).toBe(false);
  });

  it('mutant: the old pattern (no uid column) never matches, so the starting case fails', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'verify-mutant-'));
    try {
      const original = readFileSync(lib, 'utf8');
      const mutated = original.replace("'^[0-9]+ [0-9]+ sh /init'", "'^[0-9]+ sh /init'");
      expect(mutated).not.toBe(original);
      writeFileSync(path.join(dir, 'verify-lib.sh'), mutated);
      expect(running(starting, path.join(dir, 'verify-lib.sh'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const linux = process.platform === 'linux';

describe.skipIf(!linux)('infra/clamd/supervise.sh (fake /init, Linux /proc)', () => {
  /**
   * A fake image: `clamd` is a copy of bash (comm "clamd") looping forever; /init starts it, never reaps it, becomes tail
   * like the real one. Not a copy of `sleep`: on Ubuntu 26.04 that is a rust-coreutils multi-call binary, which refuses
   * to run under another name ("coreutils: unknown program 'clamd'").
   */
  function fixture(init: (dir: string) => string) {
    const dir = mkdtempSync(path.join(tmpdir(), 'supervise-'));
    copyFileSync(spawnSync('which', ['bash'], { encoding: 'utf8' }).stdout.trim(), path.join(dir, 'clamd'));
    chmodSync(path.join(dir, 'clamd'), 0o755);
    const initPath = path.join(dir, 'init');
    writeFileSync(initPath, init(dir), { mode: 0o755 });
    return { dir, initPath };
  }
  function run(initPath: string) {
    const child = spawn('bash', [supervise], {
      env: { ...process.env, CLAMD_SUPERVISE_INIT: initPath, CLAMD_SUPERVISE_POLL_S: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    const exited = new Promise<{ code: number | null; out: string }>((resolve) =>
      child.on('exit', (code) => resolve({ code, out })),
    );
    return { child, exited, output: () => out };
  }
  const until = async (cond: () => boolean, ms = 10_000) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const LOOP = 'while :; do sleep 1; done';
  const FAKE_INIT = (dir: string) =>
    `#!/bin/sh\n${dir}/clamd -c '${LOOP}' &\necho $! >${dir}/clamd.pid\nexec tail -f /dev/null\n`;

  it('exits 1 when clamd is killed, although the dead clamd stays a zombie under the never-reaping tail', async () => {
    const { dir, initPath } = fixture(FAKE_INIT);
    const { exited, output } = run(initPath);
    try {
      await until(() => output().includes('clamd is process'));
      const pid = Number(readFileSync(path.join(dir, 'clamd.pid'), 'utf8').trim());
      process.kill(pid, 'SIGKILL');
      const result = await Promise.race([
        exited,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no exit: ${output()}`)), 10_000)),
      ]);
      expect(result.code).toBe(1);
      expect(result.out).toMatch(/has ended, exiting so the container is restarted/);
    } finally {
      spawnSync('pkill', ['-f', `${dir}/`]);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('keeps running while clamd lives', async () => {
    const { dir, initPath } = fixture(FAKE_INIT);
    const { child, exited, output } = run(initPath);
    try {
      await until(() => output().includes('clamd is process'));
      const early = await Promise.race([exited, new Promise<null>((r) => setTimeout(() => r(null), 2_500))]);
      expect(early).toBeNull();
    } finally {
      child.kill('SIGTERM');
      await exited;
      spawnSync('pkill', ['-f', `${dir}/`]);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('ignores a second clamd process: it neither ends the container when it exits nor keeps a dead one alive', async () => {
    const { dir, initPath } = fixture(FAKE_INIT);
    const { child, exited, output } = run(initPath);
    try {
      await until(() => output().includes('clamd is process'));
      const second = spawn(path.join(dir, 'clamd'), ['-c', LOOP], { stdio: 'ignore' });
      await new Promise((r) => setTimeout(r, 300));
      second.kill('SIGKILL');
      await new Promise((r) => second.on('exit', r));
      const early = await Promise.race([exited, new Promise<null>((r) => setTimeout(() => r(null), 2_500))]);
      expect(early).toBeNull();
    } finally {
      child.kill('SIGTERM');
      await exited;
      spawnSync('pkill', ['-f', `${dir}/`]);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('passes on the exit status of /init when it ends before clamd ever started', async () => {
    const { dir, initPath } = fixture(() => '#!/bin/sh\nexit 7\n');
    try {
      expect((await run(initPath).exited).code).toBe(7);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
