// Static check of the gateway location of the browser learning events (AN-7, AN-043, ADR 0008 R79), read as text, no
// Docker: POST /api/learning-events, its trailing-slash and other-case spellings all land in the `learning` zone
// (20 r/s, burst 40 per address: a class of 300 behind one NAT address sends ~10 batches a second) on top of the API
// floor. The live 429 is k6 learning.js (AN-10).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

interface Location {
  readonly modifier: string;
  readonly pattern: string;
  readonly body: string;
}

// Same location parser as chapter-body-limit.test.ts and gateway-234.test.ts (copied: importing a test file would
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
const template = readFileSync(path.join(root, 'infra/nginx/templates/default.conf.template'), 'utf8');
const uncommented = template.replace(/#.*$/gm, '');

describe('AN-043: the learning zone of the gateway', () => {
  it('AN-043: zone `learning` per address at 20 r/s', () => {
    expect(uncommented).toMatch(/^limit_req_zone \$binary_remote_addr zone=learning:10m rate=20r\/s;$/m);
  });

  it.each(['/api/learning-events', '/api/learning-events/', '/api/Learning-Events'])(
    'AN-043: %s is limited by the learning zone (burst 40) and the API floor, and reaches the app',
    (uri) => {
      const body = locationFor(template, uri)?.body ?? '';
      expect(body).toMatch(/limit_req zone=learning burst=40 nodelay;/);
      expect(body).toMatch(/limit_req zone=api burst=500 nodelay;/);
      expect(body).toMatch(/proxy_pass \$app_upstream;/);
      // NIT-4: a large body stops at the gateway (16 KiB); the app's own 8 kB limit answers 413 problem+json below it.
      expect(body).toMatch(/client_max_body_size 16k;/);
    },
  );

  it('the learning zone limits only the learning events (not RUM, not the rest of the API)', () => {
    for (const uri of ['/api/rum', '/api/chapters', '/api/attempts']) {
      expect(locationFor(template, uri)?.body ?? '', uri).not.toMatch(/zone=learning/);
    }
  });
});
