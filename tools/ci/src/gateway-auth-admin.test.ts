// Static check of the identity-admin block at the gateway (zlesak/mish#369, hardening): the Keycloak admin console and
// admin REST API (/auth/admin…) and the master realm are answered 404 by nginx itself in every spelling a client can
// send, never proxied, while every Keycloak path the SPA and the mish realm use still reaches Keycloak. Read as text,
// no Docker; infra/scripts/smoke.sh probes the same spellings against the running gateway.
//
// nginx picks a location by the normalised URI ($uri): query string dropped, %XX decoded, `.`/`..` segments resolved,
// repeated slashes merged (merge_slashes, on by default). Keycloak routes case-sensitively and refuses `;` and
// non-normalised paths itself (400), but the gateway answers on its own so the result does not depend on that.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

interface Location {
  readonly modifier: string;
  readonly pattern: string;
  readonly body: string;
}

// Same location parser as chapter-body-limit.test.ts (copied like the other nginx tests: importing a test file would
// register its tests here too).
function locations(conf: string): Location[] {
  // A pattern may be double-quoted (nginx needs that for `;`, `{` or `}` in it); the quotes are not part of it.
  const re = /location\s+(~\*?|=|\^~)?\s*("[^"]*"|[^\s;{}]+)\s*\{((?:'[^']*'|[^{}']|\{(?:'[^']*'|[^{}'])*\})*)\}/g;
  return [...conf.replace(/#.*$/gm, '').matchAll(re)].map(([, modifier = '', pattern, body]) => ({
    modifier,
    pattern: pattern!.replace(/^"(.*)"$/, '$1'),
    body: body!,
  }));
}

/** nginx's URI normalisation before location matching (ngx_http_parse_complex_uri, merge_slashes on). */
function normalise(requestUri: string): string {
  const raw = requestUri.split('?')[0]!;
  const decoded = raw.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  const out: string[] = [];
  for (const segment of decoded
    .replace(/\/{2,}/g, '/')
    .split('/')
    .slice(1)) {
    if (segment === '.') continue;
    if (segment === '..') out.pop();
    else out.push(segment);
  }
  const last = decoded.split('/').pop();
  return '/' + out.join('/') + (last === '.' || last === '..' ? '/' : '');
}

/**
 * The full nginx choice: an exact match; else the longest prefix, final if it is `^~`; else the first matching regex
 * in file order; else that longest prefix. Only the public server (server_name ${EXTERNAL_HOSTNAME}) counts.
 */
function locationFor(conf: string, requestUri: string): Location | undefined {
  const uri = normalise(requestUri);
  const all = locations(conf);
  const exact = all.find((l) => l.modifier === '=' && l.pattern === uri);
  if (exact) return exact;
  const prefix = all
    .filter((l) => (l.modifier === '' || l.modifier === '^~') && uri.startsWith(l.pattern))
    .sort((a, b) => b.pattern.length - a.pattern.length)[0];
  if (prefix?.modifier === '^~') return prefix;
  const regex = all.find(
    (l) =>
      (l.modifier === '~' || l.modifier === '~*') && new RegExp(l.pattern, l.modifier === '~*' ? 'i' : '').test(uri),
  );
  return regex ?? prefix;
}

const root = path.resolve(import.meta.dirname, '../../..');
const full = readFileSync(path.join(root, 'infra/nginx/templates/default.conf.template'), 'utf8');
const template = full.slice(full.indexOf('server_name ${EXTERNAL_HOSTNAME};'));
const proxiesToKeycloak = (l: Location | undefined) => /proxy_pass \$keycloak_upstream;/.test(l?.body ?? '');
const answers404 = (l: Location | undefined) => /^\s*return 404;\s*$/.test(l?.body ?? '') && !proxiesToKeycloak(l);

describe('#369: the URI normalisation used here behaves like nginx', () => {
  it.each([
    ['/auth//admin', '/auth/admin'],
    ['/auth/%61dmin?x=1', '/auth/admin'],
    ['/auth/x/../admin', '/auth/admin'],
    ['/auth/./admin/', '/auth/admin/'],
    ['/auth/admin%3Bx', '/auth/admin;x'],
  ])('%s -> %s', (raw, uri) => {
    expect(normalise(raw)).toBe(uri);
  });

  it('every location pattern with `;`, `{` or `}` is quoted (unquoted, nginx refuses to start)', () => {
    const declared = [...full.replace(/#.*$/gm, '').matchAll(/^\s*location\s+(?:~\*?|=|\^~)?\s*(.*)$/gm)];
    expect(declared.length).toBeGreaterThan(20);
    for (const [line, rest] of declared) {
      expect(rest!, line).toMatch(/^("[^"]*"|[^\s;{}"]+)\s*\{/);
    }
  });

  it('merge_slashes stays on (default), so /auth//admin is matched as /auth/admin', () => {
    expect(full.replace(/#.*$/gm, '')).not.toMatch(/merge_slashes\s+off/);
  });
});

describe('#369: the identity-admin path is answered 404 by the gateway in every spelling', () => {
  it.each([
    '/auth/admin',
    '/auth/admin/',
    '/auth/admin?x=1',
    '/auth/admin/?x=1',
    '/auth/admin/master/console/',
    '/auth/admin/realms/mish/users',
    '/auth//admin',
    '/auth//admin/',
    '/auth///admin/master/console/',
    '/auth/%61dmin',
    '/auth/%61dmin/',
    '/auth/%61%64%6d%69%6e/master/console/',
    '/auth/admin%2Fmaster/console/',
    '/auth/./admin',
    '/auth/x/../admin',
    '/auth/admin;x=1',
    '/auth/admin;jsessionid=1/master/console/',
    '/auth/admin%3Bx/master/console/',
    '/auth/Admin',
    '/auth/ADMIN/',
    '/auth/aDmIn/realms/mish',
  ])('%s', (uri) => {
    const l = locationFor(template, uri);
    expect(answers404(l), `${uri} -> ${l?.modifier} ${l?.pattern}`).toBe(true);
  });
});

describe('#369: the master realm is answered 404 by the gateway in every spelling', () => {
  it.each([
    '/auth/realms/master',
    '/auth/realms/master/',
    '/auth/realms/master?x=1',
    '/auth/realms/master/.well-known/openid-configuration',
    '/auth/realms/master/protocol/openid-connect/token',
    '/auth/realms/master/login-actions/authenticate',
    '/auth//realms//master/',
    '/auth/realms/%6daster/',
    '/auth/realms/master;x/',
    '/auth/realms/master%3Bx/',
    '/auth/realms/MASTER/',
    '/auth/realms/Master/protocol/openid-connect/token',
  ])('%s', (uri) => {
    const l = locationFor(template, uri);
    expect(answers404(l), `${uri} -> ${l?.modifier} ${l?.pattern}`).toBe(true);
  });
});

describe('#369: Keycloak paths the SPA and the mish realm use still reach Keycloak', () => {
  it.each([
    '/auth/realms/mish/.well-known/openid-configuration',
    '/auth/realms/mish/protocol/openid-connect/auth?client_id=mish-spa',
    '/auth/realms/mish/protocol/openid-connect/token',
    '/auth/realms/mish/protocol/openid-connect/certs',
    '/auth/realms/mish/protocol/openid-connect/logout',
    '/auth/realms/mish/protocol/openid-connect/userinfo',
    '/auth/realms/mish/protocol/openid-connect/login-status-iframe.html',
    '/auth/realms/mish/protocol/openid-connect/3p-cookies/step1.html',
    '/auth/realms/mish/login-actions/authenticate?session_code=x',
    '/auth/realms/mish/account',
    '/auth/realms/mish/account/',
    '/auth/resources/abc12/login/keycloak.v2/css/styles.css',
    // Names that only start like the blocked ones.
    '/auth/administrator',
    '/auth/adminx/',
    '/auth/realms/masters/.well-known/openid-configuration',
    '/auth/realms/mish/admin',
  ])('%s', (uri) => {
    const l = locationFor(template, uri);
    expect(proxiesToKeycloak(l), `${uri} -> ${l?.modifier} ${l?.pattern}`).toBe(true);
  });

  it('the token endpoint keeps its login rate limit', () => {
    expect(locationFor(template, '/auth/realms/mish/protocol/openid-connect/token')?.body).toMatch(
      /limit_req zone=login /,
    );
  });
});
