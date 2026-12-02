// Static check of the chapter body limit at the gateway (M2-5, T-B7-04): a chapter save request carries the whole
// document, up to CONTENT_LIMITS.requestBytes = 2 MiB (@mish/content), the size of the stored document: since V11-6 the
// editor uploads every picture itself and a save carries only ids (until then 16 MiB, for pasted data URLs: ADR 0007 R58,
// DEVCR-V11-5 MAJOR-1). nginx lets 2 MiB through for them, and only for them; the app has the same limit for
// /api/chapters (apps/api chapters.test.ts "2 MiB request"). Image uploads have their own location (6m, zone `upload`,
// V11-5). Read as text, no Docker.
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
  it('@mish/content: 2 MiB per save request (both limits follow it) and per stored document', () => {
    expect(read('packages/content/src/schema/index.ts')).toMatch(/requestBytes:\s*2 \* 1024 \* 1024,/);
    expect(read('packages/content/src/schema/index.ts')).toMatch(/documentBytes:\s*2 \* 1024 \* 1024,/);
    expect(read('apps/api/src/modules/chapters/body-limit.ts')).toMatch(
      /CHAPTER_BODY_LIMIT_BYTES = CONTENT_LIMITS\.requestBytes;/,
    );
  });

  it('createChapter and updateChapter accept 2 MiB and not a byte more (V11-6), under the API rate limit', () => {
    for (const uri of ['/api/chapters', '/api/chapters/', '/api/chapters/665f1c2ab4a3e21f9c0d1e7a']) {
      expect(bodyLimitFor(template, uri), uri).toBe(2 * MiB);
      expect(locationFor(template, uri)?.body, uri).toMatch(/limit_req zone=api\b/);
      expect(locationFor(template, uri)?.body, uri).toMatch(/proxy_pass \$app_upstream;/);
    }
  });

  it("a chapter save over the limit is answered with problem+json 413 CHAPTER_TOO_LARGE (common.yaml ChapterTooLarge, #234), not nginx's HTML page nor the file text", () => {
    for (const uri of ['/api/chapters', '/api/chapters/665f1c2ab4a3e21f9c0d1e7a']) {
      expect(locationFor(template, uri)?.body, uri).toMatch(/error_page 413 = @chapter_too_large;/);
    }
    const named = locations(template).find((l) => l.pattern === '@chapter_too_large');
    expect(named?.body).toMatch(/default_type application\/problem\+json;/);
    expect(named?.body).toMatch(/include \/etc\/nginx\/snippets\/headers-common\.conf;/);
    const body = /return 413 '([^']*)';/.exec(named?.body ?? '');
    // The same number as client_max_body_size of the chapter location (2m) and CONTENT_LIMITS.requestBytes.
    expect(JSON.parse(body![1]!)).toEqual({
      type: '/problems/chapter-too-large',
      title: 'Chapter too large',
      status: 413,
      code: 'CHAPTER_TOO_LARGE',
      params: { maxMegabytes: bodyLimitFor(template, '/api/chapters') / MiB },
    });
    // The upload locations keep the file text.
    expect(locationFor(template, '/api/chapters/images')?.body).toMatch(/error_page 413 = @upload_too_large;/);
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

  it('uploadChapterImage (R58): its own location before the chapter one, 6 MiB, zone upload, 401 without a token', () => {
    for (const uri of ['/api/chapters/images', '/api/chapters/images/']) {
      const location = locationFor(template, uri);
      expect(location?.pattern, uri).toBe('^/api/chapters/images/?$');
      expect(bodyLimitFor(template, uri), uri).toBe(6 * MiB);
      expect(location?.body).toMatch(/limit_req zone=upload\b/);
      expect(location?.body).toMatch(/error_page 413 = @upload_too_large;/);
      expect(location?.body).toMatch(/if \(\$http_authorization = ""\) \{\s*return 401 /);
      expect(location?.body).toMatch(/proxy_pass \$app_upstream;/);
    }
    // The upload zone counts POST only; a download (GET, two levels down) is the general /api/ location without a body.
    expect(template).toMatch(/"~\^POST \/api\/chapters\/images\/\?\$"\s+\$binary_remote_addr;/);
    expect(locationFor(template, '/api/chapters/images/665f1c2ab4a3e21f9c0d1e7a')?.pattern).toBe('/api/');
    expect(bodyLimitFor(template, '/api/chapters/images/665f1c2ab4a3e21f9c0d1e7a')).toBe(1 * MiB);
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
