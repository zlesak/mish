// Static checks of the release stack (W11): compose files, Dockerfiles and the nginx template, read as text, so they
// run in `turbo test` without Docker. infra/deploy/verify.sh checks the running stack.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDocument, type Document } from 'yaml';

const infra = path.resolve(import.meta.dirname, '../../../infra');
const read = (file: string) => readFileSync(path.join(infra, file), 'utf8');

/** compose YAML with its `!reset` tags (compose ≥ 2.24) kept as plain values. */
interface ComposeService {
  image?: string;
  stop_grace_period?: string;
  environment?: Record<string, string>;
}
interface ComposeFile {
  services: Record<string, ComposeService>;
}

function compose(text: string): ComposeFile {
  const doc: Document = parseDocument(text, {
    customTags: [{ tag: '!reset', resolve: (value: unknown) => value, collection: 'seq' } as never],
  });
  if (doc.errors.length > 0) throw new Error(doc.errors.join('\n'));
  return doc.toJS() as ComposeFile;
}

/** compose duration ("15s", "1m30s", "500ms") in milliseconds. */
export function durationMs(value: string): number {
  let total = 0;
  const re = /(\d+(?:\.\d+)?)(ms|s|m|h)/g;
  let consumed = '';
  for (const [all, n, unit] of value.matchAll(re)) {
    consumed += all;
    total += Number(n) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[unit as 'ms' | 's' | 'm' | 'h'];
  }
  if (consumed !== value || consumed === '') throw new Error(`not a compose duration: ${value}`);
  return total;
}

/** Image references: no `latest`, an explicit tag (variables allowed only in the name prefix and the tag). */
export function imageProblem(ref: string): string | undefined {
  // Compose variables (${MISH_REGISTRY:-}, ${MISH_VERSION:?…}) stand for one name part or the tag.
  const [nameAndTag] = ref.replace(/\$\{[^}]*\}/g, 'VAR').split('@');
  const tagStart = nameAndTag!.lastIndexOf(':');
  if (tagStart <= nameAndTag!.lastIndexOf('/')) return `${ref}: no tag (would mean latest)`;
  const tag = nameAndTag!.slice(tagStart + 1);
  if (tag === '' || /latest/i.test(tag)) return `${ref}: tag "${tag}"`;
  return undefined;
}

const base = compose(read('compose.yaml'));
const staging = compose(read('compose.staging.yaml'));
const template = read('nginx/templates/default.conf.template');
const dockerfiles = readdirSync(path.join(infra, 'docker')).filter((f) => f.endsWith('.Dockerfile'));

describe('images', () => {
  it('imageProblem: refuses latest and missing tags, accepts pinned ones', () => {
    expect(imageProblem('nginx')).toBeDefined();
    expect(imageProblem('nginx:latest')).toBeDefined();
    expect(imageProblem('quay.io/keycloak/keycloak')).toBeDefined();
    expect(imageProblem('localhost:5000/mish-app')).toBeDefined();
    expect(imageProblem('${MISH_REGISTRY:-}mish-app:${MISH_VERSION:?x}')).toBeUndefined();
    expect(imageProblem('${MISH_REGISTRY:-}mish-app')).toBeDefined();
    expect(imageProblem('nginx:1.30.8-alpine')).toBeUndefined();
    expect(imageProblem('node:24.22.3-alpine3.24@sha256:116b')).toBeUndefined();
  });

  it('every compose service image has an explicit tag and none is latest', () => {
    const refs = [base, staging].flatMap((c) => Object.values(c.services).flatMap((s) => (s.image ? [s.image] : [])));
    expect(refs.length).toBeGreaterThan(8);
    expect(refs.map(imageProblem).filter(Boolean)).toEqual([]);
  });

  it('the release images are tagged with the release version, never a fixed tag', () => {
    expect(staging.services['app']!.image).toMatch(/mish-app:\$\{MISH_VERSION:\?/);
    expect(staging.services['release']!.image).toMatch(/mish-web:\$\{MISH_VERSION:\?/);
  });

  it.each(dockerfiles)('%s: every base image is pinned by tag and sha256 digest', (file) => {
    const text = read(`docker/${file}`);
    const args = Object.fromEntries([...text.matchAll(/^ARG (\w+)=(\S+)/gm)].map((m) => [m[1], m[2]]));
    const froms = [...text.matchAll(/^FROM (\S+)/gm)].map((m) => m[1]!.replace(/^\$\{(\w+)\}$/, (_, a) => args[a]));
    expect(froms.length).toBeGreaterThan(0);
    for (const ref of froms) {
      expect(imageProblem(ref!), `${file}: ${ref}`).toBeUndefined();
      expect(ref, `${file}: ${ref} needs a digest`).toMatch(/@sha256:[0-9a-f]{64}$/);
    }
  });

  it.each(dockerfiles)('%s: the final stage runs as a non-root user', (file) => {
    const text = read(`docker/${file}`);
    const finalStage = text.slice(text.lastIndexOf('\nFROM '));
    const users = [...finalStage.matchAll(/^USER (\S+)/gm)].map((m) => m[1]);
    expect(users.length, `${file}: no USER in the final stage`).toBeGreaterThan(0);
    expect(users.at(-1)).not.toMatch(/^(root|0)(:|$)/);
  });

  it.each(dockerfiles)('%s: the final stage removes npm, npx, yarn and corepack (DEVCR-V4 N1)', (file) => {
    const text = read(`docker/${file}`).replaceAll('\\\n', ' '); // join continuation lines
    const removal = /^RUN rm -rf (.*)$/m.exec(text.slice(text.lastIndexOf('\nFROM ')))?.[1] ?? '';
    for (const tool of ['npm', 'npx', 'corepack', 'yarn', 'yarnpkg'])
      expect(removal).toContain(`/usr/local/bin/${tool}`);
  });

  it.each(dockerfiles)('%s: no CA certificate or proxy secret is baked in (BuildKit secret only)', (file) => {
    const text = read(`docker/${file}`);
    expect(text).not.toMatch(/^\s*(COPY|ADD)\s.*\.(pem|crt)\b/im);
    expect(text).not.toMatch(/zscaler/i);
    expect(text).not.toMatch(/update-ca-certificates/);
    // DEVCR-V4: the CA path must not be baked into the image environment either.
    expect(text).not.toMatch(/^\s*ENV\b.*NODE_EXTRA_CA_CERTS/m);
  });
});

describe('app shutdown and streaming limits', () => {
  const app = staging.services['app'] as Required<ComposeService>;

  it('stop_grace_period leaves the queue its whole shutdown grace plus ≥ 3 s (QUEUE_SHUTDOWN_GRACE_MS)', () => {
    const grace = Number(app.environment['QUEUE_SHUTDOWN_GRACE_MS']);
    expect(grace).toBeGreaterThan(0);
    expect(durationMs(app.stop_grace_period)).toBeGreaterThanOrEqual(grace + 3000);
  });

  it('the SSE location reads longer than two heartbeats, unbuffered and uncompressed (SSE_HEARTBEAT_S)', () => {
    const heartbeatS = Number(app.environment['SSE_HEARTBEAT_S']);
    const sse = /location ~ \^\/api\/operations\/\[\^\/\]\+\/events\$ \{([^}]*)\}/.exec(template)?.[1];
    expect(sse, 'SSE location missing').toBeDefined();
    const timeout = /proxy_read_timeout (\d+)s;/.exec(sse!)?.[1];
    expect(Number(timeout)).toBeGreaterThanOrEqual(2 * heartbeatS);
    expect(sse).toMatch(/proxy_buffering off;/);
    expect(sse).toMatch(/gzip off;/);
  });

  it('text/event-stream is never in gzip_types', () => {
    const types = /^gzip_types ([^;]*);/m.exec(template)?.[1] ?? '';
    expect(types).toMatch(/application\/javascript/);
    expect(types).not.toMatch(/event-stream/);
  });

  it('durationMs reads compose durations', () => {
    expect(durationMs('15s')).toBe(15_000);
    expect(durationMs('1m30s')).toBe(90_000);
    expect(durationMs('500ms')).toBe(500);
    expect(() => durationMs('15')).toThrow();
  });
});

// DEVCR-V4 m4: `release/` in the root .gitignore once silently ignored apps/api/src/release (W11 round 1).
describe('.gitignore', () => {
  const ignored = (file: string) => {
    try {
      execFileSync('git', ['check-ignore', '-q', '--no-index', file], { cwd: path.resolve(infra, '..') });
      return true;
    } catch {
      return false;
    }
  };
  it('ignores the root release/ output of pnpm build:release, but no source directory named release', () => {
    expect(ignored('release/2026.11.28-abc1234/index.html')).toBe(true);
    expect(ignored('apps/api/src/release/release.ts')).toBe(false);
    expect(ignored('docs/release/notes.md')).toBe(false);
  });
});
