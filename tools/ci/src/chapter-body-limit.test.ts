// Static check of the chapter body limit at the gateway (M2-5, T-B7-04): chapter writes carry the whole document, up to
// CONTENT_LIMITS.documentBytes = 16 MiB (@mish/content), so nginx must let 16 MiB through for them, and only for them;
// the app has the same limit for /api/chapters (apps/api chapters.test.ts "16 MiB body"). Read as text, no Docker.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const template = read('infra/nginx/templates/default.conf.template');

interface Location {
  readonly modifier: string;
  readonly pattern: string;
  readonly body: string;
}

/**
 * Locations with at most one level of nested blocks (`if`, an inner location), in file order. Single-quoted strings
 * (the JSON body of a `return`) may contain braces.
 */
export function locations(conf: string): Location[] {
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
export function locationFor(conf: string, uri: string): Location | undefined {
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
export function bodyLimitFor(conf: string, uri: string): number {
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

const MiB = 1024 * 1024;

describe('chapter body limit at the gateway (T-B7-04)', () => {
  it('@mish/content still budgets 16 MiB per document (the value both limits follow)', () => {
    expect(read('packages/content/src/schema/index.ts')).toMatch(/documentBytes:\s*16 \* 1024 \* 1024,/);
    expect(read('apps/api/src/modules/chapters/body-limit.ts')).toMatch(
      /CHAPTER_BODY_LIMIT_BYTES = CONTENT_LIMITS\.documentBytes;/,
    );
  });

  it('createChapter and updateChapter accept 16 MiB, under the API rate limit', () => {
    for (const uri of ['/api/chapters', '/api/chapters/', '/api/chapters/665f1c2ab4a3e21f9c0d1e7a']) {
      expect(bodyLimitFor(template, uri), uri).toBe(16 * MiB);
      expect(locationFor(template, uri)?.body, uri).toMatch(/limit_req zone=api\b/);
      expect(locationFor(template, uri)?.body, uri).toMatch(/proxy_pass \$app_upstream;/);
    }
  });

  it('refuses a chapter request without Authorization with 401 problem+json before reading a body (MAJOR-1)', () => {
    const body = locationFor(template, '/api/chapters')?.body ?? '';
    expect(body).toMatch(/default_type application\/problem\+json;/);
    const refusal = /if \(\$http_authorization = ""\) \{\s*return 401 '([^']*)';\s*\}/.exec(body);
    expect(refusal, 'if ($http_authorization = "") { return 401 … }').not.toBeNull();
    expect(JSON.parse(refusal![1]!)).toEqual({
      type: '/problems/unauthorized',
      title: 'Unauthorized',
      status: 401,
      code: 'UNAUTHENTICATED',
    });
  });

  it('the rest of the API keeps its limits: 1 MB by default, the upload paths theirs', () => {
    expect(bodyLimitFor(template, '/api/chapters/abc/publish')).toBe(1 * MiB);
    expect(bodyLimitFor(template, '/api/chapters/abc/access-grants')).toBe(1 * MiB);
    expect(bodyLimitFor(template, '/api/rum')).toBe(1 * MiB);
    // The Moodle import is a ZIP (upload location), never cut down to the chapter limit.
    expect(bodyLimitFor(template, '/api/chapters/imports/moodle')).toBeGreaterThan(16 * MiB);
    expect(locationFor(template, '/api/chapters/imports/moodle')?.body).toMatch(/limit_req zone=upload\b/);
    // M2-4: the model upload keeps its own large limit; createModel/updateModel JSON stays at the default.
    expect(bodyLimitFor(template, '/api/models/uploads')).toBeGreaterThan(16 * MiB);
    expect(bodyLimitFor(template, '/api/models')).toBe(1 * MiB);
  });

  it('bodyLimitFor/locationFor: a missing chapter location falls back to 1 MB (what the mutant would do)', () => {
    const without = template
      .replace(/#.*$/gm, '')
      .replace(
        /location ~ \^\/api\/chapters\(\/\[\^\/\]\+\)\?\/\?\$ \{(?:'[^']*'|[^{}']|\{(?:'[^']*'|[^{}'])*\})*\}/,
        '',
      );
    expect(without).not.toBe(template.replace(/#.*$/gm, ''));
    expect(bodyLimitFor(without, '/api/chapters')).toBe(1 * MiB);
  });
});
