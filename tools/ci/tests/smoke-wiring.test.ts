// infra/scripts/smoke.sh as a whole, with `docker`, `curl` and `sleep` stubbed: what it does with a probe's exit code
// and with the release `current` points at. The stubs answer little, so most checks fail; only these are looked at.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const smoke = path.resolve(import.meta.dirname, '../../../infra/scripts/smoke.sh');
const dir = mkdtempSync(path.join(tmpdir(), 'smoke-wiring-'));

// PROBE_RC is what every probe ends with, CURRENT where the release volume's `current` points.
const docker = `#!/usr/bin/env bash
probe() {
  [ "$PROBE_RC" = 0 ] || echo "connection error: ECONNREFUSED: stub $1" >&2
  [ "$PROBE_RC" != 0 ] || echo "$2"
  exit "$PROBE_RC"
}
case "$*" in
  *"sse-probe.mjs client"*) probe sse '{"status":200}' ;;
  *clamd-instream.pl*) cat >/dev/null; probe clamd 'stream: OK' ;;
  *rate-limit-probe.mjs*) cat >/dev/null; probe login '{"rate":"30r/s"}' ;;
  *"readlink /srv/releases/current"*) echo "$CURRENT" ;;
  *"ls /srv/releases/current/remotes/placeholder"*) [ "$CURRENT" = placeholder ] && echo expose.js ;;
  *"get users"*) echo '[{"id":"alice"}]' ;;
  *"inspect -f"*) echo stub ;;
esac
`;

// Every request is answered with all the headers the checks read: smoke.sh ends at an answer without them.
const curl = `#!/usr/bin/env bash
printf '%s: x\\n' 'HTTP/2 200' Strict-Transport-Security X-Content-Type-Options Referrer-Policy Permissions-Policy \\
  Content-Security-Policy X-Frame-Options Content-Type Cache-Control Content-Encoding
`;

beforeAll(() => {
  writeFileSync(path.join(dir, 'docker'), docker);
  writeFileSync(path.join(dir, 'curl'), curl);
  writeFileSync(path.join(dir, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
  for (const stub of ['docker', 'curl', 'sleep']) chmodSync(path.join(dir, stub), 0o755);
  const env = ['EXTERNAL_BASE_URL=https://localhost:1', 'EXTERNAL_HOSTNAME=localhost', 'MONGO_DB=stub'];
  writeFileSync(path.join(dir, 'env'), [...env, 'KEYCLOAK_ADMIN_USER=stub', 'KEYCLOAK_ADMIN_PASSWORD=stub'].join('\n'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (probeRc: number, current: string) =>
  spawnSync('bash', [smoke], {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${dir}:${process.env['PATH']}`,
      ENV_FILE: path.join(dir, 'env'),
      PROBE_RC: String(probeRc),
      CURRENT: current,
    },
  }).stdout;

const probeChecks = [
  'SSE location answers 200 text/event-stream',
  'clamd detects the EICAR test string',
  'login zone found in the running config',
];
const placeholderChecks = ['/remotes/placeholder/remoteEntry.js: 200', 'static .js is sent gzip-compressed'];

describe('smoke.sh', () => {
  it('a probe that ends with 3 is one failed check naming the error, its checks are not run', () => {
    const out = run(3, 'placeholder');
    for (const [label, probe] of [
      ['SSE', 'sse'],
      ['clamd', 'clamd'],
      ['login rate limit', 'login'],
    ]) {
      expect(out).toContain(`FAIL  ${label}: not checked, connection error: ECONNREFUSED: stub ${probe}`);
    }
    for (const check of probeChecks) expect(out).not.toContain(check);
    expect(out).toMatch(/SMOKE FAILED: \d+ check/);
  });

  it('a probe that answers has its checks run', () => {
    const out = run(0, 'placeholder');
    expect(out).not.toContain('not checked');
    for (const check of probeChecks) expect(out).toContain(check);
  });

  it('on the placeholder: says the root files are skipped and checks the placeholder files', () => {
    const out = run(0, 'placeholder');
    expect(out).toContain('(skip /page-init.js and /mf-manifest.json: no release is deployed');
    for (const check of placeholderChecks) expect(out).toContain(check);
  });

  it('on a release: checks its root files, skips what only the placeholder has and runs to the end', () => {
    const out = run(0, '1.2.3');
    expect(out).toContain('/page-init.js: a file of release 1.2.3');
    expect(out).toContain(
      '(skip, current is 1.2.3: cache headers, security headers, gzip and MIME types of its hashed files and remotes ' +
        'are not checked)',
    );
    for (const check of placeholderChecks) expect(out).not.toContain(check);
    for (const check of probeChecks) expect(out).toContain(check);
    expect(out).toMatch(/SMOKE FAILED: \d+ check/);
  });
});
