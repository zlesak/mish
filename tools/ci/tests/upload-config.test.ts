// Static checks of the model upload path in the gateway (M2-4, ADR 0005 R30): read as text, so they run without
// Docker. Model files are uploaded one per request to /api/models/uploads; nginx must let 150 MiB through, stream it
// to the app (no request buffering), answer an oversized body as problem+json and rate-limit uploads per address with
// room for one whole model. The live counterpart is infra/scripts/smoke.sh against the running stack.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const template = readFileSync(path.join(root, 'infra/nginx/templates/default.conf.template'), 'utf8');

/** 150 MiB per file: docs/nfr.md and @mish/model-files MAX_FILE_BYTES (models-clamd.test.ts uploads exactly this). */
const MAX_FILE_BYTES = 150 * 1024 * 1024;

interface Location {
  readonly modifier: string;
  readonly pattern: string;
  readonly body: string;
}
/** Top-level-in-server regex and named locations, in file order. */
function locations(conf: string): Location[] {
  const out: Location[] = [];
  // A block ends at its closing line: an `if` or a JSON body inside has braces of its own.
  const re = /^ {4}location\s+(~\*?|=|\^~)?\s*(\S+)\s*\{(.*?)^ {4}\}/gms;
  for (const [, modifier = '', pattern = '', body = ''] of conf.matchAll(re)) out.push({ modifier, pattern, body });
  return out;
}
const regexLocations = () => locations(template).filter((l) => l.modifier.startsWith('~'));
/** The location nginx picks for a URI among regex locations: the first match in file order. */
const routed = (uri: string) =>
  regexLocations().find((l) => new RegExp(l.pattern, l.modifier === '~*' ? 'i' : '').test(uri));
const directive = (body: string, name: string) => new RegExp(`(?:^|;|\\s)${name}\\s+([^;]+);`).exec(body)?.[1]?.trim();
const bytes = (size: string) => {
  const m = /^(\d+)([kmg]?)$/i.exec(size);
  if (m === null) throw new Error(`size ${size}`);
  return Number(m[1]) * { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[m[2]!.toLowerCase() as '' | 'k' | 'm' | 'g'];
};

describe('model uploads through the gateway (M2-4, R30)', () => {
  const upload = routed('/api/models/uploads');

  it('/api/models/uploads has its own location, ahead of the general model location', () => {
    expect(upload?.pattern).toMatch(/uploads/);
    expect(routed('/api/models/uploads/')?.pattern).toBe(upload?.pattern);
    expect(routed('/api/models')?.pattern).not.toMatch(/uploads/);
    expect(routed('/api/models/665f1c2ab4a3e21f9c0d1e7a')?.pattern).not.toMatch(/uploads/);
  });

  it('lets one 150 MiB file plus the multipart framing through, and no more than 2 MiB over', () => {
    const limit = bytes(directive(upload!.body, 'client_max_body_size')!);
    expect(limit).toBeGreaterThan(MAX_FILE_BYTES);
    expect(limit - MAX_FILE_BYTES).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it('streams the body to the app (no request buffering) with upload-sized timeouts', () => {
    expect(directive(upload!.body, 'proxy_request_buffering')).toBe('off');
    expect(Number.parseInt(directive(upload!.body, 'client_body_timeout')!, 10)).toBeGreaterThanOrEqual(60);
    expect(Number.parseInt(directive(upload!.body, 'proxy_read_timeout')!, 10)).toBeGreaterThanOrEqual(120);
  });

  it('answers a body over the limit as problem+json FILE_TOO_LARGE (M2-1 hand-off)', () => {
    expect(directive(upload!.body, 'error_page')).toBe('413 = @upload_too_large');
    // Its JSON contains braces, so it is cut out up to the closing brace on its own line.
    const start = template.indexOf('location @upload_too_large {');
    const named = start < 0 ? undefined : { body: template.slice(start, template.indexOf('\n    }', start)) };
    expect(directive(named!.body, 'default_type')).toBe('application/problem+json');
    const json = /return\s+413\s+'([^']+)'/.exec(named!.body)?.[1];
    expect(JSON.parse(json!)).toEqual({
      type: '/problems/file-too-large',
      title: 'File too large',
      status: 413,
      code: 'FILE_TOO_LARGE',
    });
    expect(named!.body).toContain('headers-common.conf');
  });

  it('every upload is counted in zone=upload, and the zone lets a whole model (22 files + create) through at once', () => {
    expect(upload!.body).toMatch(/limit_req\s+zone=upload\s+burst=(\d+)/);
    const burst = Number(/limit_req\s+zone=upload\s+burst=(\d+)/.exec(upload!.body)![1]);
    expect(burst).toBeGreaterThanOrEqual(23);
    const map = /map "\$request_method \$uri" \$upload_limit_key \{([^}]*)\}/.exec(template)![1]!;
    const keyed = (line: string) =>
      [...map.matchAll(/"~([^"]+)"\s+\$binary_remote_addr;/g)].some(([, re]) => new RegExp(re!).test(line));
    expect(keyed('POST /api/models/uploads')).toBe(true);
    expect(keyed('POST /api/models')).toBe(true);
    expect(keyed('POST /api/models/pictures')).toBe(true);
    expect(keyed('GET /api/models')).toBe(false);
    const rate = /limit_req_zone \$upload_limit_key zone=upload:\S+ rate=(\d+)r\/m;/.exec(template);
    expect(Number(rate![1])).toBeGreaterThanOrEqual(12);
  });

  it('a model picture has its own location: its limit and a little framing through, problem+json over it', () => {
    const picture = routed('/api/models/pictures')!;
    expect(picture.pattern).toMatch(/pictures/);
    expect(routed('/api/models/pictures/')?.pattern).toBe(picture.pattern);
    expect(routed('/api/models/665f1c2ab4a3e21f9c0d1e7a')?.pattern).not.toMatch(/pictures/);
    const limit = bytes(directive(picture.body, 'client_max_body_size')!);
    // docs/api/model.yaml: 1 000 000 bytes, the app's own refusal just over it.
    expect(limit).toBeGreaterThan(1_000_000 + 64 * 1024);
    expect(limit).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(directive(picture.body, 'error_page')).toBe('413 = @upload_too_large');
    expect(picture.body).toMatch(/limit_req\s+zone=upload\s+burst=40\s/);
    expect(picture.body).toContain('$http_authorization = ""');
  });

  it('every location of zone=upload answers 429 as problem+json, Retry-After = the interval of the zone', () => {
    const upload = locations(template).filter((l) => /limit_req\s+zone=upload\s/.test(l.body));
    expect(upload).toHaveLength(4);
    for (const { body } of upload) expect(body).toMatch(/error_page 429 = @upload_too_many;/);
    const named = locations(template).find((l) => l.pattern === '@upload_too_many')!.body;
    const rate = Number(/zone=upload:\S+ rate=(\d+)r\/m;/.exec(template)![1]);
    expect(named).toContain(`add_header Retry-After ${60 / rate} always;`);
    expect(directive(named, 'default_type')).toBe('application/problem+json');
    expect(JSON.parse(/return\s+429\s+'([^']+)'/.exec(named)![1]!)).toMatchObject({
      status: 429,
      code: 'REQUEST_INVALID',
    });
    expect(named).toContain('headers-common.conf');
  });

  it('createModel / updateModel are JSON: the default small body limit, but still the upload zone', () => {
    const models = routed('/api/models')!;
    expect(directive(models.body, 'client_max_body_size')).toBeUndefined();
    expect(models.body).toMatch(/limit_req\s+zone=upload/);
  });
});
