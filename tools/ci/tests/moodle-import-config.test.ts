// Static check of the Moodle import path in the gateway (M2-11, #115): a ZIP of up to 150 MiB to
// /api/chapters/imports/moodle must get its own location (the 16m chapter location and the 1m default would cut it),
// be streamed to the app (no request buffering), answer an oversized body as problem+json, refuse a request without
// Authorization before reading a body and keep its own rate limit (zone `import`, #356: not the uploads' `upload`).
// Read as text, no Docker; infra/scripts/smoke.sh proves the separate zone against the running nginx.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const template = readFileSync(path.join(root, 'infra/nginx/templates/default.conf.template'), 'utf8');
const MiB = 1024 * 1024;
/** apps/api import limits (IMPORT_LIMITS.archiveBytes) = docs/nfr.md 150 MB. */
const ARCHIVE_BYTES = 150 * MiB;

interface Location {
  readonly modifier: string;
  readonly pattern: string;
  readonly body: string;
}
/** Locations with one level of nested blocks (`if`), comments removed; single-quoted strings may hold braces. */
function locations(conf: string): Location[] {
  const re = /location\s+(~\*?|=|\^~)?\s*(\S+)\s*\{((?:'[^']*'|[^{}']|\{(?:'[^']*'|[^{}'])*\})*)\}/g;
  return [...conf.replace(/#.*$/gm, '').matchAll(re)].map(([, modifier = '', pattern, body]) => ({
    modifier,
    pattern: pattern!,
    body: body!,
  }));
}
/** nginx's choice for this template: exact, then the first matching regex, then the longest prefix. */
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
const directive = (body: string, name: string) => new RegExp(`(?:^|;|\\s)${name}\\s+([^;]+);`).exec(body)?.[1]?.trim();
const bytes = (size: string) => {
  const m = /^(\d+)([kmg]?)$/i.exec(size);
  if (m === null) throw new Error(`size ${size}`);
  return Number(m[1]) * { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[m[2]!.toLowerCase() as '' | 'k' | 'm' | 'g'];
};

describe('Moodle import through the gateway (M2-11, #115)', () => {
  const uri = '/api/chapters/imports/moodle';
  const location = locationFor(template, uri);

  it('has its own location, not the chapter location (2m) and not the default', () => {
    expect(location?.pattern).toMatch(/imports\/moodle/);
    expect(locationFor(template, `${uri}/`)?.pattern).toBe(location?.pattern);
    expect(locationFor(template, '/api/chapters')?.pattern).not.toMatch(/imports/);
  });

  it('lets one 150 MiB archive plus the multipart framing through, and no more than 2 MiB over', () => {
    const limit = bytes(directive(location!.body, 'client_max_body_size')!);
    expect(limit).toBeGreaterThan(ARCHIVE_BYTES);
    expect(limit - ARCHIVE_BYTES).toBeLessThanOrEqual(2 * MiB);
  });

  it('streams the body to the app with upload-sized timeouts', () => {
    expect(directive(location!.body, 'proxy_request_buffering')).toBe('off');
    expect(Number.parseInt(directive(location!.body, 'client_body_timeout')!, 10)).toBeGreaterThanOrEqual(60);
    expect(Number.parseInt(directive(location!.body, 'proxy_read_timeout')!, 10)).toBeGreaterThanOrEqual(120);
  });

  it('answers an oversized body as problem+json FILE_TOO_LARGE and keeps its rate limit', () => {
    expect(location!.body).toMatch(/error_page 413 = @upload_too_large;/);
    const named = locations(template).find((l) => l.pattern === '@upload_too_large');
    expect(named?.body).toMatch(/return 413 '\{[^']*"code":"FILE_TOO_LARGE"/);
    expect(location!.body).toMatch(/limit_req zone=import\b/);
    expect(location!.body).toMatch(/proxy_pass \$app_upstream;/);
  });

  it('refuses a request without Authorization with 401 problem+json before reading the body', () => {
    expect(location!.body).toMatch(/default_type application\/problem\+json;/);
    const refusal = /if \(\$http_authorization = ""\) \{\s*return 401 '([^']*)';\s*\}/.exec(location!.body);
    expect(refusal).not.toBeNull();
    expect(JSON.parse(refusal![1]!)).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
  });

  it('mutant: without its own location the import falls to the 1m default (the check would fail)', () => {
    const without = template
      .replace(/#.*$/gm, '')
      .replace(
        /location ~ \^\/api\/chapters\/imports\/moodle\/\?\$ \{(?:'[^']*'|[^{}']|\{(?:'[^']*'|[^{}'])*\})*\}/,
        '',
      );
    expect(without).not.toBe(template.replace(/#.*$/gm, ''));
    expect(locationFor(without, uri)?.pattern ?? '').not.toMatch(/imports\/moodle/);
  });
});

/** The body of `map "$request_method $uri" $<key>` in the template. */
const mapBody = (conf: string, key: string) =>
  new RegExp(`map "\\$request_method \\$uri" \\$${key} \\{([^}]*)\\}`).exec(conf)?.[1] ?? '';
/** The map's `default` value (nginx: "" when there is none). */
const mapDefault = (conf: string, key: string) => /^\s*default\s+(\S+);/m.exec(mapBody(conf, key))?.[1] ?? '""';
/** Does the map count `line` (a non-empty key)? nginx: the first matching regex entry, else the default. */
function counts(conf: string, key: string, line: string): boolean {
  for (const [, re, value] of mapBody(conf, key).matchAll(/"~([^"]+)"\s+(\S+);/g)) {
    if (new RegExp(re!).test(line)) return value !== '""';
  }
  return mapDefault(conf, key) !== '""';
}
/** Why the import does not have its own zone in `conf` (empty: it has). */
function sharedZoneProblems(conf: string): string[] {
  const problems: string[] = [];
  const uncommented = conf.replace(/#.*$/gm, '');
  const importBody = locationFor(conf, '/api/chapters/imports/moodle')?.body ?? '';
  if (!/^limit_req_zone \$import_limit_key zone=import:\d+m rate=30r\/m;$/m.test(uncommented)) {
    problems.push('no zone import keyed by $import_limit_key at 30 r/m');
  }
  if (!/limit_req zone=import burst=5 nodelay;/.test(importBody))
    problems.push('import location: no zone=import burst=5');
  if (/limit_req zone=upload\b/.test(importBody)) problems.push('import location still in zone=upload');
  for (const uri of ['/api/models/uploads', '/api/models', '/api/models/abc', '/api/chapters/images']) {
    const body = locationFor(conf, uri)?.body ?? '';
    if (!/limit_req zone=upload burst=40 nodelay;/.test(body)) problems.push(`${uri}: not in zone=upload burst=40`);
    if (/limit_req zone=import\b/.test(body)) problems.push(`${uri}: drains zone=import`);
  }
  const inImport = locations(conf).filter((l) => /limit_req zone=import\b/.test(l.body));
  if (inImport.length !== 1) problems.push(`zone=import used by ${inImport.length} locations`);
  if (counts(uncommented, 'upload_limit_key', 'POST /api/chapters/imports/moodle'))
    problems.push('upload key counts the import');
  for (const line of [
    'POST /api/models/uploads',
    'POST /api/models',
    'PUT /api/models/abc',
    'POST /api/chapters/images',
  ]) {
    if (!counts(uncommented, 'upload_limit_key', line)) problems.push(`upload key does not count ${line}`);
  }
  if (mapDefault(uncommented, 'import_limit_key') !== '""') problems.push('import key default is not empty');
  for (const line of ['POST /api/chapters/imports/moodle', 'POST /api/chapters/imports/moodle/']) {
    if (!counts(uncommented, 'import_limit_key', line)) problems.push(`import key does not count ${line}`);
  }
  for (const line of ['GET /api/chapters/imports/moodle', 'POST /api/models/uploads', 'POST /api/chapters/images']) {
    if (counts(uncommented, 'import_limit_key', line)) problems.push(`import key counts ${line}`);
  }
  return problems;
}

describe('the Moodle import has its own rate zone, uploads do not drain it (#356)', () => {
  it("zone import: the uploads' key (POST, per address) and rate, burst 5, only on the import location", () => {
    expect(sharedZoneProblems(template)).toEqual([]);
  });

  it('mutant: the shared upload bucket of before #356 fails the check', () => {
    const shared = template.replace('limit_req zone=import burst=5 nodelay;', 'limit_req zone=upload burst=5 nodelay;');
    expect(shared).not.toBe(template);
    expect(sharedZoneProblems(shared)).toEqual(
      expect.arrayContaining(['import location: no zone=import burst=5', 'import location still in zone=upload']),
    );
  });

  it('mutant: an import key that counts every request by default (not only POST) fails the check', () => {
    const anchor = 'map "$request_method $uri" $import_limit_key {';
    const start = template.indexOf(anchor);
    const end = template.indexOf('}', start);
    const map = template.slice(start, end).replace(/default(\s+)"";/, 'default$1$binary_remote_addr;');
    const everything = `${template.slice(0, start)}${map}${template.slice(end)}`;
    expect(everything).not.toBe(template);
    expect(sharedZoneProblems(everything)).toEqual(
      expect.arrayContaining(['import key default is not empty', 'import key counts GET /api/chapters/imports/moodle']),
    );
  });

  it('mutant: PUT /api/models/{id} dropped from the upload key fails the check', () => {
    const dropped = template.replace(/^\s*"~\^PUT \/api\/models\/\[\^\/\]\+\/\?\$"\s+\$binary_remote_addr;\n/m, '');
    expect(dropped).not.toBe(template);
    expect(sharedZoneProblems(dropped)).toEqual(['upload key does not count PUT /api/models/abc']);
  });

  it('mutant: an upload location that also counts in zone import fails the check', () => {
    const anchor = 'location ~ ^/api/models/uploads/?$ {\n        limit_req zone=api burst=500 nodelay;';
    const draining = template.replace(anchor, `${anchor}\n        limit_req zone=import burst=5 nodelay;`);
    expect(draining).not.toBe(template);
    expect(sharedZoneProblems(draining)).toEqual(
      expect.arrayContaining(['/api/models/uploads: drains zone=import', 'zone=import used by 2 locations']),
    );
  });
});
