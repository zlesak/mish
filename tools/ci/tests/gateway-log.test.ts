// AUD-016: the gateway writes the path without the query, like the app. Static checks of the template and of the compose
// files (no Docker), and one run of the real nginx image with the real template: requests with a query and a referrer
// with a query, then the container's own output is read. Locally the run needs the image already on the machine.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

interface Logging {
  driver?: string;
  options?: Record<string, string>;
}
interface ComposeFile {
  services: Record<string, { image?: string; logging?: Logging }>;
}
const compose = (file: string) =>
  parseDocument(read(file), {
    merge: true,
    customTags: [{ tag: '!reset', resolve: (value: unknown) => value, collection: 'seq' } as never],
  }).toJS() as ComposeFile;

const base = compose('infra/compose.yaml');
const staging = compose('infra/compose.staging.yaml');
const bounded: Logging = {
  driver: 'json-file',
  options: {
    'max-size': '${LOG_MAX_SIZE:-100m}',
    'max-file': '${LOG_MAX_FILE:-10}',
    labels: 'com.docker.compose.service,com.docker.compose.project',
  },
};

describe('container logs have a size limit', () => {
  it.each(Object.keys(base.services))('compose.yaml: %s', (name) => {
    expect(base.services[name]!.logging).toEqual(bounded);
  });

  // The other services of the overlay take the setting over from compose.yaml.
  it.each(Object.keys(staging.services).filter((name) => !(name in base.services)))(
    'compose.staging.yaml: %s',
    (name) => {
      expect(staging.services[name]!.logging).toEqual(bounded);
    },
  );
});

const IMAGE = base.services.nginx!.image!;
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', timeout: 150_000 });
// CI may pull the image; a developer's machine only uses what it already has.
const runnable = process.env.CI !== undefined || docker('image', 'inspect', IMAGE).status === 0;

// The app: answers 200, and closes the connection without an answer when asked to (an upstream failure).
const STUB = `server {
    listen 3000;
    access_log off;
    location / {
        if ($arg_fail) { return 444; }
        return 200 "ok";
    }
}
`;

describe.runIf(runnable)('AUD-016: what the running gateway writes', () => {
  const name = `mish-gateway-log-test-${process.pid}`;
  const stage = mkdtempSync(path.join(tmpdir(), 'gateway-log-'));
  let access = '';
  let errors = '';

  const inside = (script: string) => docker('exec', name, 'sh', '-c', script).stdout;
  const https = (uri: string, extra = '') =>
    `curl -sk -o /dev/null --resolve gateway.test:8443:127.0.0.1 ${extra} 'https://gateway.test:8443${uri}'`;
  /** A request written byte by byte, for lines no HTTP client would send. */
  const raw = (request: string) => `printf '${request}' | nc -w 2 127.0.0.1 8080 >/dev/null`;
  const referer = `-e 'https://gateway.test/people?q=zz-referrer#zz-fragment'`;

  beforeAll(() => {
    const nginx = path.join(stage, 'etc/nginx');
    mkdirSync(path.join(nginx, 'ssl'), { recursive: true });
    for (const dir of ['templates', 'snippets']) {
      cpSync(path.join(root, 'infra/nginx', dir), path.join(nginx, dir), { recursive: true });
    }
    writeFileSync(path.join(nginx, 'templates/stub.conf.template'), STUB);
    cpSync(path.join(root, 'infra/nginx/placeholder'), path.join(stage, 'srv/releases/current'), { recursive: true });
    execFileSync(
      'openssl',
      [
        ...'req -x509 -nodes -days 1 -newkey rsa:2048 -subj /CN=gateway.test'.split(' '),
        ...['-keyout', path.join(nginx, 'ssl/privkey.pem'), '-out', path.join(nginx, 'ssl/fullchain.pem')],
      ],
      { stdio: 'ignore' },
    );

    const env = {
      EXTERNAL_BASE_URL: 'https://gateway.test',
      EXTERNAL_HOSTNAME: 'gateway.test',
      APP_UPSTREAM: '127.0.0.1:3000',
      KEYCLOAK_UPSTREAM: '127.0.0.1:3001', // nothing listens: Keycloak is down
      NGINX_ENVSUBST_FILTER: '^(EXTERNAL_BASE_URL|EXTERNAL_HOSTNAME|APP_UPSTREAM|KEYCLOAK_UPSTREAM)$',
    };
    const created = docker(
      ...['create', '--name', name, '--network', 'none'],
      ...['--pull', process.env.CI === undefined ? 'never' : 'missing'],
      ...Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]),
      IMAGE,
    );
    expect(created.status, created.stderr).toBe(0);
    expect(docker('cp', `${stage}/.`, `${name}:/`).status).toBe(0);
    expect(docker('start', name).status).toBe(0);

    const ready = inside(
      'for i in $(seq 50); do wget -q -O /dev/null http://127.0.0.1:8080/healthz && echo up && break; sleep 0.2; done',
    );
    expect(ready, docker('logs', name).stderr).toContain('up');

    inside(
      [
        https('/api/models?q=zz-query', `${referer} -A probe-agent`),
        https('/api/models/a%20b?q=zz-encoded'),
        https('/?code=zz-code'),
        https('/API/users?q=zz-upper'),
        https('/api/Users?q=zz-mixed&fail=1'),
        // A body too large is an error line of its own, also where the answer would not read it.
        raw(
          'POST /big?q=zz-body HTTP/1.1\\r\\nHost: a\\r\\nContent-Length: 99999999\\r\\nConnection: close\\r\\n\\r\\n',
        ),
        raw(
          'POST /healthz?q=zz-health HTTP/1.1\\r\\nHost: a\\r\\nContent-Length: 99999999\\r\\nConnection: close\\r\\n\\r\\n',
        ),
        https('/static/missing.js?v=zz-static'),
        https('/auth/realms/mish/login-actions/authenticate?session_code=zz-session', referer),
        https('/auth/realms/mish/protocol/openid-connect/logout?id_token_hint=zz-hint', referer),
        https('/api/users?q=zz-person&fail=1', referer),
        https('/api/results/students?studentName=zz-student&fail=1'),
        https('/api/models?fail=1'),
        // The seventh call with one token is over the limit of the impact preview (burst 5).
        `for i in $(seq 8); do ${https('/api/models/m1/impact?x=zz-limited', `-H 'Authorization: Bearer aaaa.bbbb.cccc' ${referer}`)}; done`,
        `curl -s -o /dev/null 'http://127.0.0.1:8080/redirected?q=zz-plain'`,
        `curl -sk -o /dev/null 'https://127.0.0.1:8443/other-host?q=zz-host'`,
        raw(
          'GET http://gateway.test/absolute?q=zz-absolute HTTP/1.1\\r\\nHost: gateway.test\\r\\nConnection: close\\r\\n\\r\\n',
        ),
        raw('GET /broken?q=zz-broken HTTP/9.9\\r\\n\\r\\n'),
        raw('zz-garbage?q=zz-garbage\\r\\n\\r\\n'),
      ].join('\n'),
    );
    const logs = docker('logs', name);
    // The entrypoint writes to the same stream; the access log lines start with an address.
    access = logs.stdout
      .split('\n')
      .filter((line) => /^\d+\.\d+\.\d+\.\d+ /.test(line))
      .join('\n');
    errors = logs.stderr;
  }, 170_000);

  afterAll(() => {
    docker('rm', '-f', name);
    rmSync(stage, { recursive: true, force: true });
  });

  /** The access lines whose request is this method and path. */
  const lines = (request: string) => access.split('\n').filter((line) => line.includes(`"${request} HTTP/`));

  it('the access log holds no query and no fragment', () => {
    expect(access).not.toMatch(/zz-|\?/);
  });

  it('it holds the method, the path, the protocol, and the referrer without its query', () => {
    expect(lines('GET /api/models')[0]).toMatch(
      /^127\.0\.0\.1 - - \[[^\]]+\] "GET \/api\/models HTTP\/2\.0" 200 2 "https:\/\/gateway\.test\/people" "probe-agent" "-" request_id=/,
    );
  });

  it('the path is written as it was sent, and "-" stands for no referrer', () => {
    expect(lines('GET /api/models/a%20b')[0]).toContain(' "-" "curl/');
  });

  it.each([
    'GET /',
    'GET /static/missing.js',
    'GET /auth/realms/mish/login-actions/authenticate',
    'GET /auth/realms/mish/protocol/openid-connect/logout',
    'GET /api/users',
    'GET /api/results/students',
    'GET /redirected',
    'GET /other-host',
    'GET /absolute',
  ])('%s is written once', (request) => {
    expect(lines(request)).toHaveLength(1);
  });

  it('a request line nginx cannot read is written with its status and no content', () => {
    expect(access.match(/\] "[- ]*" (400|505) /g)).toHaveLength(2);
  });

  it('error lines name no query of the people search, the sign-in pages or a refused request', () => {
    expect(lines('GET /api/models/m1/impact').join()).toContain('" 429 ');
    expect(errors).not.toMatch(
      /zz-(query|encoded|code|session|hint|person|student|limited|plain|host|broken|garbage|mixed|body|health)/,
    );
    expect(errors).not.toMatch(/\/api\/users|\/api\/results|\/auth\/realms/);
  });

  it('only the lowercase /api prefix reaches the app, as for every other route', () => {
    // The release's index.html (static), not the app.
    expect(lines('GET /API/users')[0]).toMatch(/" 200 (?!2 )\d+ /);
    expect(lines('GET /api/Users')[0]).toContain('" 502 ');
  });

  it('a failed upstream is still in the error log elsewhere, and everywhere in the status', () => {
    expect(errors).toMatch(/upstream prematurely closed connection.*GET \/api\/models\?fail=1/);
    expect(lines('GET /api/users')[0]).toContain('" 502 ');
    expect(lines('GET /auth/realms/mish/login-actions/authenticate')[0]).toContain('" 502 ');
  });
});
