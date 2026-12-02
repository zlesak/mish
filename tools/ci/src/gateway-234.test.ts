// Static checks of the gateway follow-ups of zlesak/mish#234 (review of v1.1), read as text, no Docker:
// - one X-Content-Type-Options per response: the app sets it on files it serves (chapter images, docs images) and
//   nginx adds it to every response (headers-common.conf), so nginx drops the upstream copy (DEVCR-V11-5);
// - previewModelImpact reads up to 64 CSVs per request, so it has its own per-token rate limit (DEVCR-V11-9 round 2),
//   answered as problem+json (Spectral `mish-error-problem-json`).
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
  const re = /location\s+(~\*?|=|\^~)?\s*(\S+)\s*\{((?:'[^']*'|[^{}']|\{(?:'[^']*'|[^{}'])*\})*)\}/g;
  return [...conf.replace(/#.*$/gm, '').matchAll(re)].map(([, modifier = '', pattern, body]) => ({
    modifier,
    pattern: pattern!,
    body: body!,
  }));
}

/** An exact match first, then the first matching regex in file order, else the longest prefix. */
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

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const template = read('infra/nginx/templates/default.conf.template');
const proxy = read('infra/nginx/snippets/proxy.conf');
const common = read('infra/nginx/snippets/headers-common.conf');
const uncommented = (conf: string) => conf.replace(/#.*$/gm, '');

describe('#234: X-Content-Type-Options appears once (DEVCR-V11-5)', () => {
  it('nginx adds nosniff to every response it proxies and drops the upstream copy (proxy.conf)', () => {
    expect(uncommented(common)).toMatch(/add_header X-Content-Type-Options "nosniff" always;/);
    expect(uncommented(proxy)).toMatch(/^proxy_hide_header X-Content-Type-Options;$/m);
  });

  it('every location that proxies with proxy.conf also adds the common headers (the header is never lost)', () => {
    const proxied = locations(template).filter((l) =>
      /include \/etc\/nginx\/snippets\/(proxy|keycloak)\.conf;/.test(l.body),
    );
    expect(proxied.length).toBeGreaterThanOrEqual(10);
    for (const l of proxied) {
      const keycloak = /include \/etc\/nginx\/snippets\/keycloak\.conf;/.test(l.body);
      // keycloak.conf includes headers-common.conf itself.
      if (!keycloak) expect(l.body, l.pattern).toMatch(/include \/etc\/nginx\/snippets\/headers-common\.conf;/);
    }
    expect(uncommented(read('infra/nginx/snippets/keycloak.conf'))).toMatch(
      /include \/etc\/nginx\/snippets\/headers-common\.conf;/,
    );
  });

  it('the chapter image download (general /api/ location) is one of them', () => {
    const l = locationFor(template, '/api/chapters/images/665f1c2ab4a3e21f9c0d1e7a');
    expect(l?.pattern).toBe('/api/');
    expect(l?.body).toMatch(/include \/etc\/nginx\/snippets\/proxy\.conf;/);
  });
});

describe('#234: previewModelImpact has a per-token rate limit (DEVCR-V11-9 round 2)', () => {
  const uri = '/api/models/665f1c2ab4a3e21f9c0d1e7a/impact';

  it('the zone is keyed by the caller’s token (the attempt-write key), 10 per minute', () => {
    expect(template).toMatch(/limit_req_zone \$attempt_token zone=impact:10m rate=10r\/m;/);
  });

  it('its own location applies the zone with a small burst under the API floor and proxies to the app', () => {
    for (const u of [uri, `${uri}/`]) {
      const l = locationFor(template, u);
      expect(l?.pattern, u).toBe('^/api/models/[^/]+/impact/?$');
      expect(l?.body).toMatch(/limit_req zone=api burst=500 nodelay;/);
      expect(l?.body).toMatch(/limit_req zone=impact burst=5 nodelay;/);
      expect(l?.body).toMatch(/proxy_pass \$app_upstream;/);
      expect(l?.body).toMatch(/include \/etc\/nginx\/snippets\/headers-common\.conf;/);
    }
    // Nothing else of the model API is limited by it.
    for (const other of ['/api/models', '/api/models/665f1c2ab4a3e21f9c0d1e7a', '/api/models/uploads']) {
      expect(locationFor(template, other)?.body, other).not.toMatch(/zone=impact/);
    }
  });

  it('a refusal is problem+json 429 with Retry-After, not nginx’s HTML page', () => {
    expect(locationFor(template, uri)?.body).toMatch(/error_page 429 = @impact_too_many;/);
    const named = locations(template).find((l) => l.pattern === '@impact_too_many');
    expect(named?.body).toMatch(/default_type application\/problem\+json;/);
    expect(named?.body).toMatch(/add_header Retry-After 6 always;/);
    expect(named?.body).toMatch(/include \/etc\/nginx\/snippets\/headers-common\.conf;/);
    const body = /return 429 '([^']*)';/.exec(named?.body ?? '');
    expect(JSON.parse(body![1]!)).toEqual({
      type: 'about:blank',
      title: 'Too many requests',
      status: 429,
      code: 'REQUEST_INVALID',
    });
  });
});
