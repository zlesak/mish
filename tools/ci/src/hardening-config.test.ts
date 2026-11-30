// Static checks of the W15 hardening (#93, #94), read as text so they run in `turbo test` without Docker. The live
// counterparts: infra/scripts/smoke.sh (login rate limit against the running nginx), infra/deploy/verify.sh (no root
// process), infra/backup/test/backup-restore-test.sh, infra/security/trivy-gate.sh.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, parseDocument } from 'yaml';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

interface Service {
  image?: string;
  user?: string;
  read_only?: boolean;
  tmpfs?: string[];
  cap_drop?: string[];
  security_opt?: string[];
  ports?: string[];
  command?: string[];
  environment?: Record<string, string>;
  healthcheck?: { test?: string[] };
}
const compose = parseDocument(read('infra/compose.yaml')).toJS() as { services: Record<string, Service> };
const template = read('infra/nginx/templates/default.conf.template');

/** The `location` blocks of the nginx template that apply `limit_req zone=<zone>`, with their regex. */
export function limitedLocations(conf: string, zone: string): { modifier: string; pattern: string }[] {
  const found: { modifier: string; pattern: string }[] = [];
  const re = /location\s+(~\*?|=|\^~)?\s*(\S+)\s*\{([^{}]*)\}/g;
  for (const [, modifier = '', pattern, body] of conf.matchAll(re)) {
    if (new RegExp(`^\\s*limit_req\\s+zone=${zone}\\b`, 'm').test(body!)) found.push({ modifier, pattern: pattern! });
  }
  return found;
}

/** Would nginx route this URI into the location? Only regex locations are modelled (the login one is a regex). */
export function matches(location: { modifier: string; pattern: string }, uri: string): boolean {
  if (location.modifier === '~') return new RegExp(location.pattern).test(uri);
  if (location.modifier === '~*') return new RegExp(location.pattern, 'i').test(uri);
  return false;
}

/** Rate (requests per second) and burst of zone=login, as configured. */
export function loginLimit(conf: string): { perSecond: number; burst: number; key: string } {
  const zone = /limit_req_zone\s+(\S+)\s+zone=login:\S+\s+rate=(\d+)r\/([sm])\s*;/.exec(conf);
  const use = /limit_req\s+zone=login\s+burst=(\d+)/.exec(conf);
  if (!zone || !use) throw new Error('zone=login not configured');
  return { key: zone[1]!, perSecond: Number(zone[2]) / (zone[3] === 'm' ? 60 : 1), burst: Number(use[1]) };
}

describe('login rate limit (T-B5-03)', () => {
  const login = limitedLocations(template, 'login');

  it('is keyed on the TCP peer address, never on a client header', () => {
    expect(loginLimit(template).key).toBe('$binary_remote_addr');
  });

  it('lets a class of 300 behind one NAT address sign in within a minute (2 zone requests each)', () => {
    // The literal "11th login a minute → 429" of #93/#94 would lock such a class out; see threat model T-B5-03.
    const { perSecond, burst } = loginLimit(template);
    expect(perSecond * 60 + burst).toBeGreaterThanOrEqual(600);
  });

  it('covers every spelling of the password post and the token endpoint', () => {
    expect(login).toHaveLength(1);
    for (const uri of [
      '/auth/realms/mish/protocol/openid-connect/token',
      '/auth/realms/mish/protocol/openid-connect/token/',
      '/auth/realms/mish/PROTOCOL/openid-connect/TOKEN',
      '/auth/realms/mish/protocol/openid-connect/Token/',
      '/auth/realms/mish/login-actions/authenticate',
      '/auth/realms/mish/LOGIN-ACTIONS/authenticate',
      '/auth/realms/other/login-actions/registration',
    ]) {
      expect(matches(login[0]!, uri), uri).toBe(true);
    }
  });

  it('leaves the login page and discovery outside the login zone', () => {
    for (const uri of [
      '/auth/realms/mish/protocol/openid-connect/auth',
      '/auth/realms/mish/.well-known/openid-configuration',
      '/auth/realms/mish/protocol/openid-connect/certs',
    ]) {
      expect(matches(login[0]!, uri), uri).toBe(false);
    }
  });

  it('limitedLocations/matches: a case-sensitive or slash-strict location would miss variants', () => {
    const strict = limitedLocations(
      'location ~ ^/auth/realms/[^/]+/(protocol/openid-connect/token$) {\n  limit_req zone=login burst=1;\n}',
      'login',
    );
    expect(matches(strict[0]!, '/auth/realms/mish/protocol/openid-connect/token')).toBe(true);
    expect(matches(strict[0]!, '/auth/realms/mish/protocol/openid-connect/token/')).toBe(false);
    expect(matches(strict[0]!, '/auth/realms/mish/PROTOCOL/openid-connect/TOKEN')).toBe(false);
  });
});

describe('Keycloak brute-force detection (realm mish, T-B5-03)', () => {
  const realm = JSON.parse(read('infra/keycloak/realm-mish.json')) as Record<string, unknown>;

  it('is on and locks an account after a handful of wrong passwords', () => {
    // nginx limits one address; per-user guessing from many addresses is Keycloak's to stop.
    expect(realm.bruteForceProtected).toBe(true);
    expect(realm.failureFactor).toBeGreaterThanOrEqual(1);
    expect(realm.failureFactor).toBeLessThanOrEqual(10);
    expect(realm.waitIncrementSeconds).toBeGreaterThan(0);
    expect(realm.maxFailureWaitSeconds).toBeGreaterThanOrEqual(60);
  });

  it('locks temporarily, never permanently (a permanent lock would let anyone lock a class out)', () => {
    expect(realm.permanentLockout).toBe(false);
  });
});

describe('nginx runs unprivileged (T-X-02)', () => {
  const nginx = compose.services.nginx!;

  it('as uid 101, read-only, without capabilities or privilege escalation', () => {
    expect(nginx.user).toBe('101:101');
    expect(nginx.read_only).toBe(true);
    expect(nginx.cap_drop).toContain('ALL');
    expect(nginx.security_opt).toContain('no-new-privileges:true');
  });

  it('pid file, temp files and the rendered config live on tmpfs owned by uid 101', () => {
    for (const dir of ['/run', '/var/cache/nginx', '/etc/nginx/conf.d', '/tmp']) {
      expect(nginx.tmpfs?.some((t) => t.startsWith(`${dir}:`) && t.includes('uid=101'))).toBe(true);
    }
  });

  it('listens only on unprivileged ports, and compose publishes those (host ports unchanged)', () => {
    const listens = [...template.matchAll(/^\s*listen\s+(\d+)/gm)].map((m) => Number(m[1]));
    expect(listens.length).toBeGreaterThan(0);
    for (const port of listens) expect(port).toBeGreaterThanOrEqual(1024);
    expect(nginx.ports).toEqual(['${HTTP_PORT:-9080}:8080', '${HTTPS_PORT:-9443}:8443']);
    expect(nginx.healthcheck?.test?.join(' ')).toContain('127.0.0.1:8080/');
  });

  it('cert-init hands the TLS key to uid 101 and keeps it private', () => {
    const command = compose.services['cert-init']!.command!.join(' ');
    expect(command).toMatch(/chown 101:101 \/certs\/privkey\.pem/);
    expect(command).toMatch(/chmod 400 \/certs\/privkey\.pem/);
  });

  it('verify.sh has no root exception for nginx any more', () => {
    const verify = read('infra/deploy/verify.sh');
    const exceptions = /root_exception\(\)[\s\S]*?\n\}/.exec(verify)![0];
    expect(exceptions).not.toMatch(/^\s*nginx\)/m);
  });
});

describe('Keycloak image and the OpenJDK AVX-512 mitigation', () => {
  const keycloak = compose.services.keycloak!;

  it('is pinned by digest', () => {
    expect(keycloak.image).toMatch(/^quay\.io\/keycloak\/keycloak:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
  });

  it('caps the JIT at AVX2 (CVE-2026-114938 needs AVX-512 VBMI intrinsics)', () => {
    expect(keycloak.environment?.JAVA_OPTS_APPEND).toMatch(/(^|\s)-XX:UseAVX=2(\s|$)/);
  });
});

interface IgnoreEntry {
  id?: string;
  paths?: string[];
  purls?: string[];
  statement?: string;
  expired_at?: string | Date;
}

/**
 * Problems of one .trivyignore.yaml entry. Deliberately independent of today's date: turbo caches this test by its
 * inputs, so a "not expired yet" check would stay green from the cache after the date passed. trivy itself enforces
 * `expired_at` on every security-scan run (an expired entry no longer hides the finding).
 */
export function ignoreEntryProblems(entry: IgnoreEntry): string[] {
  const problems: string[] = [];
  if (!entry.id || !/^(CVE|GHSA)-/.test(entry.id)) problems.push('id is not a CVE/GHSA id');
  if (!entry.paths?.length && !entry.purls?.length) problems.push('no paths/purls: it would hide the CVE everywhere');
  if (!entry.statement || entry.statement.trim().length < 80) problems.push('no statement (why it is acceptable)');
  if (!entry.statement || !/Reviewed \d{4}-\d{2}-\d{2}/.test(entry.statement)) problems.push('no "Reviewed <date>"');
  if (!entry.expired_at) problems.push('no expired_at');
  else {
    const expires = new Date(entry.expired_at);
    const reviewed = /Reviewed (\d{4}-\d{2}-\d{2})/.exec(entry.statement ?? '')?.[1];
    const days = reviewed ? (expires.getTime() - new Date(reviewed).getTime()) / 86_400_000 : Infinity;
    if (Number.isNaN(expires.getTime())) problems.push('expired_at is not a date');
    else if (days > 92) problems.push(`expires ${Math.round(days)} days after its review (max 92)`);
  }
  return problems;
}

describe('.trivyignore.yaml: only justified, expiring exceptions', () => {
  const file = parse(read('.trivyignore.yaml')) as { vulnerabilities?: IgnoreEntry[] } & Record<string, unknown>;

  it('holds only vulnerability entries', () => {
    expect(Object.keys(file)).toEqual(['vulnerabilities']);
  });

  it('every entry has an id, a scope, a statement with its review date and an expiry ≤ 92 days after it', () => {
    for (const entry of file.vulnerabilities ?? []) {
      expect(ignoreEntryProblems(entry), entry.id).toEqual([]);
    }
  });

  it('ignoreEntryProblems rejects entries without reason, scope or expiry, and long ones', () => {
    const good: IgnoreEntry = {
      id: 'CVE-2025-00001',
      paths: ['usr/bin/x'],
      statement: 'Not reachable: the binary only runs at start and never parses input. Reviewed 2026-11-28 (W15).',
      expired_at: '2027-02-26',
    };
    expect(ignoreEntryProblems(good)).toEqual([]);
    expect(ignoreEntryProblems({ ...good, statement: undefined })).not.toEqual([]);
    expect(ignoreEntryProblems({ ...good, statement: 'x'.repeat(100) })).not.toEqual([]);
    expect(ignoreEntryProblems({ ...good, expired_at: undefined })).not.toEqual([]);
    expect(ignoreEntryProblems({ ...good, paths: undefined })).not.toEqual([]);
    expect(ignoreEntryProblems({ ...good, expired_at: '2027-06-01' })).not.toEqual([]);
  });
});

interface Step {
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
}
interface Job {
  permissions?: Record<string, string>;
  steps: Step[];
}
const checkouts = (job: Job) => job.steps.filter((step) => step.uses?.startsWith('actions/checkout@'));

describe('workflows', () => {
  const workflow = (name: string) =>
    parse(read(`.github/workflows/${name}`)) as { jobs: Record<string, { steps: { run?: string; with?: unknown }[] }> };
  const runs = (name: string) =>
    Object.values(workflow(name).jobs)
      .flatMap((job) => job.steps)
      .map((step) => step.run ?? '')
      .join('\n');

  it('trivy-gate.sh gates dependencies and third-party images (security-scan) and our images with their SBOM (e2e)', () => {
    const scan = runs('security-scan.yml');
    expect(scan).toMatch(/trivy-gate\.sh deps/);
    expect(scan).toMatch(/config --images/);
    // Our images are scanned where they are built once per run (variant B, docs/runbooks/ci.md).
    const e2e = runs('e2e.yml');
    expect(e2e).toMatch(/trivy-gate\.sh image "mish-app:\$VERSION" "mish-web:\$VERSION"/);
    expect(e2e).toMatch(/sbom\.sh/);
  });

  it('trivy-gate.sh fails on CRITICAL with the one justified ignore file, never on unfixed-only', () => {
    const gate = read('infra/security/trivy-gate.sh');
    expect(gate).toMatch(/gate=\(--scanners vuln --severity CRITICAL --exit-code 1 --ignorefile \.trivyignore\.yaml/);
    expect(gate).not.toMatch(/--ignore-unfixed/);
    expect(gate).toMatch(/--include-dev-deps/);
  });

  it('the release attaches the SBOM', () => {
    expect(runs('release.yml')).toMatch(/sbom\.sh[\s\S]*gh release upload/);
  });

  it('the SBOM is built without write access and uploaded by a small job that runs no repository code', () => {
    const release = parse(read('.github/workflows/release.yml')) as {
      permissions?: Record<string, string>;
      jobs: Record<string, Job>;
    };
    expect(Object.values(release.permissions ?? {})).not.toContain('write');
    const jobs = Object.values(release.jobs);
    const build = jobs.find((job) => job.steps.some((step) => /sbom\.sh/.test(step.run ?? '')))!;
    const upload = jobs.find((job) => job.steps.some((step) => /gh release upload/.test(step.run ?? '')))!;
    expect(build).not.toBe(upload);
    expect(build.permissions).toEqual({ contents: 'read' });
    expect(checkouts(build).every((step) => step.with?.['persist-credentials'] === false)).toBe(true);
    expect(upload.permissions).toEqual({ contents: 'write' });
    expect(checkouts(upload)).toEqual([]);
    expect(upload.steps.some((step) => /pnpm|docker|\.sh\b/.test(step.run ?? ''))).toBe(false);
  });

  it('jobs that hand the Docker socket to a scanner keep no token on the runner', () => {
    const scanners = [
      ...(Object.values(workflow('security-scan.yml').jobs) as Job[]),
      ...(Object.values(workflow('e2e.yml').jobs) as Job[]).filter((job) =>
        job.steps.some((step) => /trivy-gate\.sh|sbom\.sh/.test(step.run ?? '')),
      ),
    ];
    expect(scanners.length).toBe(3);
    for (const job of scanners) {
      expect(checkouts(job).length).toBeGreaterThan(0);
      expect(checkouts(job).every((step) => step.with?.['persist-credentials'] === false)).toBe(true);
    }
  });

  it('images that get the Docker socket are pinned by digest, not by a tag alone', () => {
    for (const file of ['infra/security/trivy-gate.sh', 'infra/security/sbom.sh']) {
      const text = read(file);
      expect(text, file).toMatch(/\/var\/run\/docker\.sock/);
      const images = [...text.matchAll(/^[A-Z_]+_IMAGE="([^"]+)"/gm)].map((m) => m[1]!);
      expect(images.length, file).toBeGreaterThan(0);
      for (const image of images) expect(image, file).toMatch(/^[a-z0-9./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
    }
  });

  it('backup-restore runs the backup → restore test', () => {
    expect(runs('backup-restore.yml')).toMatch(/infra\/backup\/test\/backup-restore-test\.sh/);
  });
});

describe('backup scripts', () => {
  const backup = read('infra/backup/backup.sh');
  const restore = read('infra/backup/restore.sh');

  it('dump Mongo with the oplog and encrypt every part with age while it streams', () => {
    expect(backup).toMatch(/mongo_dump --oplog --archive --gzip \| encrypt /);
    expect(backup).toMatch(/pg_dump -U keycloak -d keycloak -Fc \| encrypt /);
    expect(backup).toMatch(/encrypt\(\) \{ age -R "\$RECIPIENTS"/);
  });

  it('module restore replaces the module (--drop): an insert-only restore would keep changed documents', () => {
    expect(restore).toMatch(/--archive --gzip --drop --quiet[\s\S]*--nsInclude "\$DB\.\$\{MODULE\}_\*"/);
  });

  it('a full restore refuses a target whose Mongo or Keycloak database already holds data', () => {
    expect(restore).toMatch(/information_schema\.tables/);
    expect(restore.indexOf('information_schema.tables')).toBeLessThan(restore.indexOf('--oplogReplay'));
  });

  it('the default output directory ./backups stays out of git', () => {
    expect(read('.gitignore')).toMatch(/^\/backups\/$/m);
  });

  it('restore replays the oplog and checks the checksums first', () => {
    expect(restore).toMatch(/mongo_restore --archive --gzip --oplogReplay/);
    expect(restore.indexOf('sha256 -c SHA256SUMS')).toBeLessThan(restore.indexOf('mongo_restore'));
  });

  it('no age private key or plaintext secret is committed under infra/', () => {
    for (const file of [
      'infra/backup/backup.sh',
      'infra/backup/restore.sh',
      'infra/backup/test/backup-restore-test.sh',
    ]) {
      expect(read(file)).not.toMatch(/AGE-SECRET-KEY-1[0-9A-Z]{20,}/);
    }
  });
});
