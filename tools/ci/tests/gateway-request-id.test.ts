// Static checks of the gateway, read as text, no Docker:
// - #993: every /api answer names its request (X-Request-Id): the app's own, or the gateway's where nginx answers
//   itself (502, 503, 504, 429, 413), and the access log holds that same id;
// - #1048: POST /api/rum is not written into the ordinary access log (address, Referer, browser); only a report that
//   was not taken is written, without them, and nginx's per-request error lines (which name the client) are off.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8').replace(/^\s*#.*$/gm, '');
const template = read('infra/nginx/templates/default.conf.template');
const common = read('infra/nginx/snippets/headers-common.conf');

/** The body of the one location with this pattern (no nested blocks in the ones asked for here). */
const location = (pattern: string) => {
  const start = template.indexOf(`location ${pattern} {`);
  expect(start, pattern).toBeGreaterThan(0);
  return template.slice(start, template.indexOf('\n    }', start));
};
/** The text of a `log_format`, its quoted parts joined. */
const logFormat = (name: string) => {
  const found = new RegExp(`^log_format ${name}((?:\\s+'[^']*')+);`, 'm').exec(template);
  expect(found, name).not.toBeNull();
  return [...found![1]!.matchAll(/'([^']*)'/g)].map(([, part]) => part).join('');
};
const mapBlock = (variable: string) => {
  const found = new RegExp(`^map ("[^"]*"|\\S+) \\${variable} \\{([^}]*)\\}`, 'm').exec(template);
  expect(found, variable).not.toBeNull();
  return { source: found![1]!, body: found![2]! };
};

describe('#993: the request id of the gateway’s own answers', () => {
  it('is nginx’s $request_id, only under /api and only when the app sent none', () => {
    const { source, body } = mapBlock('$gateway_request_id');
    expect(source).toBe('"$upstream_http_x_request_id $uri"');
    const rule = /"~([^"]+)"\s+\$request_id;/.exec(body);
    expect(body).toMatch(/default\s+"";/);
    const matches = (value: string) => new RegExp(rule![1]!).test(value);
    expect(matches(' /api/models')).toBe(true);
    expect(matches(' /api')).toBe(true);
    expect(matches('3f9ac21b-7d44-4c0e-9a51-0d2b8e6f1a77 /api/models')).toBe(false);
    expect(matches(' /apix')).toBe(false);
    expect(matches(' /auth/realms/mish')).toBe(false);
    expect(matches(' /index.html')).toBe(false);
  });

  it('every location sends it (headers-common.conf), also with an error status', () => {
    expect(common).toMatch(/^add_header X-Request-Id \$gateway_request_id always;$/m);
  });

  it('the access log holds the id the page was given', () => {
    expect(logFormat('mish')).toContain('request_id=$sent_http_x_request_id');
    // At server level: an access_log beside nginx.conf's own (http level) would write every request twice.
    expect(template).toMatch(/^ {4}access_log \/var\/log\/nginx\/access\.log mish;$/m);
    expect(template).not.toMatch(/^access_log/m);
  });
});

describe('#1048: POST /api/rum leaves no address, page or browser in the gateway’s logs', () => {
  const rum = () => location('~* ^/api/rum/?$');

  it('its access log has only reports that were not taken', () => {
    expect(rum()).toMatch(/^\s*access_log \/var\/log\/nginx\/access\.log mish_rum if=\$rum_failed;$/m);
    expect(rum().match(/access_log/g)).toHaveLength(1);
    const { source, body } = mapBlock('$rum_failed');
    expect(source).toBe('$status');
    expect(body).toMatch(/~\^\[23\]\s+0;/);
    expect(body).toMatch(/default\s+1;/);
  });

  it('that line names no client, page or browser', () => {
    const format = logFormat('mish_rum');
    expect([...format.matchAll(/\$[a-z_0-9]+/g)].map(([v]) => v).sort()).toEqual([
      '$request_method',
      '$sent_http_x_request_id',
      '$status',
      '$time_local',
      '$upstream_status',
      '$uri',
    ]);
  });

  it('nginx’s own error lines of the route (client, referrer) are not written', () => {
    expect(rum()).toMatch(/^\s*error_log \/var\/log\/nginx\/error\.log crit;$/m);
  });

  it('is still rate limited', () => {
    expect(rum()).toMatch(/limit_req zone=api burst=500 nodelay;/);
    expect(rum()).toMatch(/limit_req zone=rum burst=100 nodelay;/);
  });
});
