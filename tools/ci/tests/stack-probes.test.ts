// The probes of a running stack (infra/scripts) and how smoke.sh reads them: no connection or a certificate that does
// not verify is exit 3 with its name, never a failed check of what the probe measures; and a stack without a release
// is told by where `current` points, never by a missing file.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http2 from 'node:http2';
import net, { type AddressInfo } from 'node:net';
import https from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const scripts = path.resolve(import.meta.dirname, '../../../infra/scripts');

const dir = mkdtempSync(path.join(tmpdir(), 'probes-'));
let cert = '';
let otherCert = '';
let server: http2.Http2SecureServer;
let port = 0;
let own = { key: '', cert: '' };

/** Runs `work` against `stub` listening on a free port of the loopback, then closes it. */
async function listening<T>(stub: net.Server, work: (port: number) => Promise<T>): Promise<T> {
  await new Promise<void>((resolve) => stub.listen(0, '127.0.0.1', resolve));
  try {
    return await work((stub.address() as AddressInfo).port);
  } finally {
    stub.close();
  }
}

/** A self-signed certificate like the one cert-init makes. */
function certificate(name: string, host: string): { key: string; cert: string } {
  const files = { key: path.join(dir, `${name}.key`), cert: path.join(dir, `${name}.pem`) };
  execFileSync(
    'openssl',
    ['req', '-x509', '-nodes', '-days', '30', '-newkey', 'rsa:2048', '-subj', `/CN=${host}`].concat([
      '-addext',
      `subjectAltName=DNS:${host}`,
      '-keyout',
      files.key,
      '-out',
      files.cert,
    ]),
    { stdio: 'ignore' },
  );
  return { key: readFileSync(files.key, 'utf8'), cert: readFileSync(files.cert, 'utf8') };
}

beforeAll(async () => {
  own = certificate('own', 'localhost');
  cert = own.cert;
  otherCert = certificate('other', 'localhost').cert;
  // Answers every request 429: enough for the rate-limit probe to finish, its limit checks left to smoke.sh.
  server = http2.createSecureServer({ ...own, allowHTTP1: true }, (req, res) => {
    req.resume();
    res.writeHead(429).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Asynchronous: the server above answers from this process. */
const run = (command: string, args: string[], input = '', env: NodeJS.ProcessEnv = {}) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = execFile(
      command,
      args,
      { env: { ...process.env, ...env }, timeout: 20_000 },
      (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? -1) : 0, stdout, stderr }),
    );
    child.stdin!.end(input);
  });

const nginxConfig = 'limit_req_zone $k zone=login:1m rate=30r/s;\nlimit_req zone=login burst=1 nodelay;\n';
const probes = {
  'rate-limit-probe.mjs': (base: string, host: string, ca: string) =>
    run(process.execPath, [path.join(scripts, 'rate-limit-probe.mjs'), base, host], nginxConfig, { PROBE_CA: ca }),
  'sse-probe.mjs': (base: string, host: string, ca: string) =>
    run(process.execPath, [path.join(scripts, 'sse-probe.mjs'), 'client', base, host], '', { PROBE_CA: ca }),
};

describe.each(Object.entries(probes))('%s', (_name, probe) => {
  it.each([
    ['an unknown issuer', 'localhost', () => otherCert],
    ['a certificate for another host', 'elsewhere.test', () => cert],
  ])('names %s as a certificate error, exit 3', async (_what, host, ca) => {
    const result = await probe(`https://127.0.0.1:${port}`, host, ca());
    expect(result.stderr).toMatch(/^certificate error: [A-Z_]*(CERT|UNABLE_TO)/m);
    expect(result.code).toBe(3);
    expect(result.stdout).toBe('');
  });

  it('names a refused connection as a connection error, exit 3', async () => {
    const result = await probe('https://127.0.0.1:1', 'localhost', cert);
    expect(result.stderr).toMatch(/^connection error: ECONNREFUSED/m);
    expect(result.code).toBe(3);
    expect(result.stdout).toBe('');
  });
});

describe('rate-limit-probe.mjs with a certificate it verifies', () => {
  it('prints its measurement and exits 0, whatever the limit does', async () => {
    const result = await probes['rate-limit-probe.mjs'](`https://127.0.0.1:${port}`, 'localhost', cert);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ rate: '30r/s', burst: 1, under429: 2 });
    expect(JSON.parse(result.stdout)).not.toHaveProperty('connectionEnded');
  });
});

// Once something was answered the gateway is reached: a later refusal is a result of the probe, not "no connection".
describe('rate-limit-probe.mjs when the server ends the connection', () => {
  const against = (stub: http2.Http2SecureServer) =>
    listening(stub, (at) => probes['rate-limit-probe.mjs'](`https://127.0.0.1:${at}`, 'localhost', cert));

  it('GOAWAY after answers, without any 429: it measures on and reports, exit 0', async () => {
    const stub = http2.createSecureServer(own);
    let answered = 0;
    stub.on('stream', (stream) => {
      stream.respond({ ':status': 401 });
      stream.end();
      if (++answered === 50) stream.session!.close();
    });
    const result = await against(stub);
    expect(result.stderr).not.toContain('error:');
    expect(result.code).toBe(0);
    const measured = JSON.parse(result.stdout) as { first429: unknown; variants: Record<string, number> };
    // `sent` is what reached the server, not what the probe went on to try on the ended connection.
    expect(measured).toMatchObject({ sent: answered, under429: 0, first429: null });
    expect(measured).toHaveProperty('connectionEnded', expect.stringMatching(/^ERR_HTTP2_/));
    expect(Object.values(measured.variants)).toEqual([0, 0, 0, 0, 0]);
  });

  it.each([
    ['GOAWAY at once', (session: http2.ServerHttp2Session) => session.close()],
    ['the connection dropped at once', (session: http2.ServerHttp2Session) => session.destroy()],
  ])('%s: a connection error, exit 3', async (_what, refuse) => {
    const stub = http2.createSecureServer(own);
    stub.on('session', refuse);
    const result = await against(stub);
    expect(result.stderr).toMatch(/^connection error: /m);
    expect(result.code).toBe(3);
  });
});

describe('sse-probe.mjs after an answer', () => {
  /** Answers /api/probe.json; `events` handles the request after it. */
  const against = (events: (res: import('node:http').ServerResponse) => void) =>
    listening(
      https.createServer(own, (req, res) => (req.url === '/api/probe.json' ? res.end('{}') : events(res))),
      (at) => probes['sse-probe.mjs'](`https://127.0.0.1:${at}`, 'localhost', cert),
    );

  it('a second request that gets none is a failure, not "no connection"', async () => {
    const result = await against((res) => res.socket!.destroy());
    expect(result.stderr).not.toContain('connection error:');
    expect(result.code).toBe(1);
  });

  it('a cut stream is reported as measured, exit 0', async () => {
    const result = await against((res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: first\ndata: {}\n\n', () => setTimeout(() => res.socket!.destroy(), 100));
    });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ status: 200, events: ['first'], secondMs: null });
  });
});

describe('clamd-instream.pl', () => {
  const instream = (host: string, at: number) =>
    run('perl', [path.join(scripts, 'clamd-instream.pl'), host, String(at), '-'], 'x');

  it('names a refused connection as a connection error, exit 3', async () => {
    const result = await instream('127.0.0.1', 1);
    expect(result.stderr).toMatch(/^connection error: clamd 127\.0\.0\.1:1: .*refused/m);
    expect(result.code).toBe(3);
  });

  it('names the reason when the host does not resolve (a stopped clamd), exit 3', async () => {
    const result = await instream('clamd.invalid', 3310);
    expect(result.stderr).toMatch(/^connection error: clamd clamd\.invalid:3310: .*hostname/im);
    expect(result.code).toBe(3);
  });

  it('a connection closed without a reply is exit 3', async () => {
    const stub = net.createServer((socket) => socket.once('data', () => socket.end()));
    const result = await listening(stub, (at) => instream('127.0.0.1', at));
    expect(result.stderr).toMatch(/^connection error: clamd .*: closed without a reply/m);
    expect(result.code).toBe(3);
  });
});

/** Runs `script` in bash with smoke-lib.sh sourced; fail() and check() report as smoke.sh's do. */
const bash = (script: string, env: NodeJS.ProcessEnv = {}) =>
  spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail
       pass() { echo "ok $1"; }
       fail() { echo "FAIL $1"; }
       check() { local d="$1"; shift; if "$@"; then pass "$d"; else fail "$d"; fi; }
       . "$LIB"; eval "$SCRIPT"`,
    ],
    { encoding: 'utf8', env: { ...process.env, ...env, LIB: path.join(scripts, 'smoke-lib.sh'), SCRIPT: script } },
  );

describe('smoke.sh: probe_unreachable', () => {
  it('exit 3 is one failed check naming the error', () => {
    const result = bash(
      `probe_unreachable 3 "login rate limit" $'warning\\nconnection error: ECONNREFUSED: refused' && echo skipped`,
    );
    expect(result.stdout).toBe(
      'FAIL login rate limit: not checked, connection error: ECONNREFUSED: refused\nskipped\n',
    );
  });

  it.each([0, 1])('exit %i leaves the checks to run', (code) => {
    const result = bash(`probe_unreachable ${code} "login rate limit" "{}" || echo checks`);
    expect(result.stdout).toBe('checks\n');
  });
});

describe('smoke.sh: check_release_root_files', () => {
  /** `dc exec -T nginx …` against a directory standing for /srv/releases/current of the nginx container. */
  const stubs = `
    dc() {
      case "$4" in
        readlink) echo "$CURRENT" ;;
        test) [[ " $FILES " == *" \${6##*/} "* ]] ;;
      esac
    }
    headers() { echo "headers of \${1#"$BASE"}"; }
    security_headers() { echo "security $1 $3"; }
    check_release_root_files`;
  const rootFiles = (current: string, files: string) =>
    bash(stubs, { CURRENT: current, FILES: files, BASE: 'https://x' }).stdout;

  it('the placeholder release has neither file: says so and skips both', () => {
    expect(rootFiles('placeholder', '')).toMatch(/^ {2}\(skip \/page-init\.js and \/mf-manifest\.json: no release/);
    expect(rootFiles('placeholder', '')).not.toMatch(/FAIL|security/);
  });

  it('a release is checked, both files and their headers', () => {
    expect(rootFiles('1.2.3', 'page-init.js mf-manifest.json')).toBe(
      'ok /page-init.js: a file of release 1.2.3\nsecurity /page-init.js page\n' +
        'ok /mf-manifest.json: a file of release 1.2.3\nsecurity /mf-manifest.json page\n',
    );
  });

  it.each(['page-init.js', 'mf-manifest.json'])('a release without %s fails', (missing) => {
    const files = ['page-init.js', 'mf-manifest.json'].filter((f) => f !== missing).join(' ');
    expect(rootFiles('1.2.3', files)).toContain(`FAIL /${missing}: a file of release 1.2.3`);
  });

  it('an unreadable `current` is not taken for the placeholder', () => {
    expect(rootFiles('', '')).toContain('FAIL /page-init.js');
  });
});
