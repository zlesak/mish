// Static check of the Moodle import path in the gateway (M2-11, #115): a ZIP of up to 150 MiB to
// /api/chapters/imports/moodle must get its own location (the 16m chapter location and the 1m default would cut it),
// be streamed to the app (no request buffering), answer an oversized body as problem+json, refuse a request without
// Authorization before reading a body and keep the upload rate limit. Read as text, no Docker.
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

  it('has its own location, not the chapter location (16m) and not the default', () => {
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

  it('answers an oversized body as problem+json FILE_TOO_LARGE and keeps the upload rate limit', () => {
    expect(location!.body).toMatch(/error_page 413 = @upload_too_large;/);
    const named = locations(template).find((l) => l.pattern === '@upload_too_large');
    expect(named?.body).toMatch(/return 413 '\{[^']*"code":"FILE_TOO_LARGE"/);
    expect(location!.body).toMatch(/limit_req zone=upload\b/);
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
