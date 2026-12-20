// Static check of the answer-save limits at the gateway (M3-5, ADR 0006 R42, R48, R52, threat model T-B1-05): saves are
// limited per token (a class behind one NAT address must not share a bucket), at most 16 KiB like the app, and the
// token is never logged. Read as text, no Docker; smoke.sh proves the zone on a running stack.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const template = read('infra/nginx/templates/default.conf.template');
const conf = template.replace(/#.*$/gm, '');

// Same location parser as chapter-body-limit.test.ts (copied like the other nginx tests: importing a test file would
// register its tests here too).
interface Location {
  readonly modifier: string;
  readonly pattern: string;
  readonly body: string;
}

/**
 * Locations with at most one level of nested blocks (`if`, an inner location), in file order. Single-quoted strings
 * (the JSON body of a `return`) may contain braces.
 */
function locations(conf: string): Location[] {
  const re = /location\s+(~\*?|=|\^~)?\s*(\S+)\s*\{((?:'[^']*'|[^{}']|\{(?:'[^']*'|[^{}'])*\})*)\}/g;
  // Comments may hold apostrophes and braces; nginx ignores them, so does this parser.
  return [...conf.replace(/#.*$/gm, '').matchAll(re)].map(([, modifier = '', pattern, body]) => ({
    modifier,
    pattern: pattern!,
    body: body!,
  }));
}

/**
 * nginx location choice for /api URIs, enough for this template: an exact match first, then the first matching regex in
 * file order, else the longest prefix.
 */
function locationFor(conf: string, uri: string): Location | undefined {
  const all = locations(conf);
  const exact = all.find((l) => l.modifier === '=' && l.pattern === uri);
  if (exact) return exact;
  const regex = all.find(
    (l) =>
      (l.modifier === '~' || l.modifier === '~*') && new RegExp(l.pattern, l.modifier === '~*' ? 'i' : '').test(uri),
  );
  if (regex) return regex;
  return all
    .filter((l) => l.modifier === '' && uri.startsWith(l.pattern))
    .sort((a, b) => b.pattern.length - a.pattern.length)[0];
}

/** client_max_body_size in bytes for a URI (the location's own, else the server's). */
function bodyLimitFor(conf: string, uri: string): number {
  const toBytes = (v: string) => {
    const m = /^(\d+)([kKmM]?)$/.exec(v);
    if (!m) throw new Error(`size ${v}`);
    return Number(m[1]) * (m[2]?.toLowerCase() === 'm' ? 1024 * 1024 : m[2]?.toLowerCase() === 'k' ? 1024 : 1);
  };
  const own = /client_max_body_size\s+(\S+);/.exec(locationFor(conf, uri)?.body ?? '');
  if (own) return toBytes(own[1]!);
  const server = /^ {4}client_max_body_size\s+(\S+);/m.exec(conf);
  if (!server) throw new Error('no server client_max_body_size');
  return toBytes(server[1]!);
}

/** The entries of `map <source> $<variable> { … }`: regex (null for default) and value. */
function mapEntries(source: string, variable: string): { re: RegExp | null; value: string }[] {
  const esc = source.replace(/[$"]/g, (c) => `\\${c}`);
  const block = new RegExp(`map\\s+${esc}\\s+\\$${variable}\\s*\\{([^}]*)\\}`).exec(conf);
  if (!block) throw new Error(`no map ${variable}`);
  return block[1]!.split(';').flatMap((entry): { re: RegExp | null; value: string }[] => {
    const m = /^\s*("([^"]*)"|default)\s+(\S+)\s*$/.exec(entry);
    if (!m) return [];
    if (m[1] === 'default') return [{ re: null, value: m[3]! }];
    const pattern = m[2]!;
    if (!pattern.startsWith('~')) throw new Error(`exact map keys are not used here: ${pattern}`);
    const insensitive = pattern.startsWith('~*');
    return [{ re: new RegExp(pattern.slice(insensitive ? 2 : 1), insensitive ? 'i' : ''), value: m[3]! }];
  });
}

/** What nginx puts into the variable for `input`: the first matching regex (named captures resolved), else default. */
function mapValue(source: string, variable: string, input: string): string {
  const entries = mapEntries(source, variable);
  for (const { re, value } of entries) {
    const m = re?.exec(input);
    if (m) return value.replace(/\$([A-Za-z_]+)/g, (all, name: string) => m.groups?.[name] ?? all);
  }
  return entries.find((e) => e.re === null)?.value ?? '';
}
const writeKey = (line: string) => mapValue('"$request_method $uri"', 'attempt_write_key', line);
const tokenOf = (header: string) => mapValue('$http_authorization', 'attempt_token', header);

const SAVE = '/api/attempts/0b1c2d3e-aaaa-bbbb-cccc-123456789abc/answers/q-1';

describe('answer saves at the gateway (R52, R42)', () => {
  it('R52: the attempt-write zone is keyed by the Authorization header, only for PUT of one answer', () => {
    expect(conf).toMatch(/limit_req_zone \$attempt_write_key zone=attempt-write:\d+m rate=5r\/s;/);
    expect(writeKey(`PUT ${SAVE}`)).toBe('$attempt_token');
    for (const line of [
      `GET ${SAVE}`,
      `POST ${SAVE}`,
      'POST /api/attempts',
      'POST /api/attempts/a-1/submit',
      'PUT /api/attempts/a-1/answers/q-1/extra',
      'PUT /api/attempts/a-1/answers/',
    ]) {
      expect(writeKey(line), line).toBe('""');
    }
  });

  it('R52 (DEVCR-M3-5 MAJOR-1, NIT-7): every spelling of one valid token is one bucket, different tokens are not', () => {
    const jwt = (sig: string) => `eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJiYXJ0In0.${sig}`;
    const sig = 'AbC_d-0123456789xyzQ';
    const key = sig.slice(0, -1);
    // the scheme in any case and with extra whitespace (the app: /^Bearer (…)$/i on the trimmed header)
    for (const header of [
      `Bearer ${jwt(sig)}`,
      `bearer ${jwt(sig)}`,
      `BEARER ${jwt(sig)}`,
      `BeArEr  ${jwt(sig)}`,
      ` Bearer ${jwt(sig)} `,
    ]) {
      expect(tokenOf(header), header).toBe(key);
    }
    // the 4 spellings of the signature's last base64url character (2 spare bits) that jose still verifies
    for (const last of ['Q', 'R', 'S', 'T']) expect(tokenOf(`Bearer ${jwt(sig.slice(0, -1) + last)}`), last).toBe(key);
    // another token (another signature) is another bucket; header and payload are not part of the key
    expect(tokenOf(`Bearer ${jwt('ZbC_d-0123456789xyzQ')}`)).not.toBe(key);
    expect(tokenOf(`Bearer eyJ.eyJ.${sig}`)).toBe(key);
    // no JWT-shaped bearer token → empty key → not counted (the app answers 401)
    for (const header of [
      '',
      'Basic dXNlcjpwYXNz',
      'Bearer',
      'Bearer ',
      'Bearer tok-1',
      `Bearer a.b`,
      `Bearer ${jwt(sig)} x`,
      `Bearer ${jwt(sig)}=`,
    ]) {
      expect(tokenOf(header), header).toBe('""');
    }
    // the write key is never the raw header nor the address (a class behind one NAT)
    for (const raw of ['$http_authorization', '$binary_remote_addr']) {
      expect(mapEntries('"$request_method $uri"', 'attempt_write_key').map((e) => e.value)).not.toContain(raw);
    }
  });

  it('R52: the answer location applies the zone with burst 20 under the API floor and proxies to the app', () => {
    const loc = locationFor(template, SAVE);
    expect(loc?.pattern).toBe('^/api/attempts/[^/]+/answers/[^/]+$');
    expect(loc?.body).toMatch(/limit_req zone=attempt-write burst=20 nodelay;/);
    expect(loc?.body).toMatch(/limit_req zone=api\b/);
    expect(loc?.body).toMatch(/proxy_pass \$app_upstream;/);
    // start and submit stay on the general location with the per-address submit zone
    for (const uri of ['/api/attempts', '/api/attempts/a-1/submit']) {
      expect(locationFor(template, uri)?.body, uri).toMatch(/limit_req zone=submit burst=300 nodelay;/);
      expect(mapValue('"$request_method $uri"', 'submit_limit_key', `POST ${uri}`), uri).toBe('$binary_remote_addr');
    }
  });

  it('R42: a save takes at most 16 KiB, the same value as the app', () => {
    expect(bodyLimitFor(template, SAVE)).toBe(16 * 1024);
    expect(bodyLimitFor(template, '/api/attempts/a-1/submit')).toBe(1024 * 1024);
    expect(read('apps/api/src/modules/assessment/body-limit.ts')).toMatch(/ATTEMPT_ANSWER_BODY_LIMIT = '16kb';/);
  });

  it('R52: the token is never logged (no log_format of the gateway names it)', () => {
    expect(conf).not.toMatch(/log_format[^;]*http_authorization/);
    expect(conf).not.toMatch(/log_format[^;]*attempt_write_key/);
  });
});
