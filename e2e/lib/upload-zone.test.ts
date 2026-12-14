import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { UPLOAD_ZONE, uploadZoneWait } from './upload-zone';

const template = readFileSync(
  path.resolve(import.meta.dirname, '../../infra/nginx/templates/default.conf.template'),
  'utf8',
);

describe('the gateway upload zone as the seed models it', () => {
  it('matches the gateway: 30 r/m, the Moodle import location with the smallest burst', () => {
    expect(template).toMatch(/limit_req_zone \$upload_limit_key zone=upload:\d+m rate=30r\/m;/);
    expect(UPLOAD_ZONE.ratePerSecond).toBe(0.5);
    const bursts = [...template.matchAll(/limit_req zone=upload burst=(\d+) nodelay;/g)].map((m) => Number(m[1]));
    expect(bursts.length).toBeGreaterThan(1);
    expect(UPLOAD_ZONE.smallestBurst).toBe(Math.min(...bursts));
    const importLocation = template.slice(template.indexOf('location ~ ^/api/chapters/imports/moodle/?$'));
    expect(importLocation.slice(0, importLocation.indexOf('}'))).toContain(
      `limit_req zone=upload burst=${UPLOAD_ZONE.smallestBurst} nodelay;`,
    );
  });

  it('nothing sent: no wait', () => {
    expect(uploadZoneWait([], 10_000)).toBe(0);
  });

  it('a few requests stay within the smallest burst: no wait', () => {
    expect(uploadZoneWait([0, 100, 200], 300)).toBe(0);
  });

  it('the seed (16 requests in ~9.5 s) leaves the import refused; the wait drains the excess below its burst', () => {
    const sent = Array.from({ length: 16 }, (_, i) => i * 600); // 0 … 9 s
    const now = 9_500;
    const wait = uploadZoneWait(sent, now);
    // nginx: the first request sets excess 0, each later one drains 0.3 and adds 1: 10.8 after the 16th, 10.55 at
    // 9.5 s. The import passes when excess + 1 ≤ 5, so excess ≤ 4: (10.55 − 4) / 0.5 = 13.1 s, plus the margin.
    expect(wait).toBeGreaterThan(10_000);
    expect(wait).toBeLessThan(16_000);
  });

  it('waiting the answer is enough, and the time already passed counts', () => {
    const sent = Array.from({ length: 16 }, (_, i) => i * 600);
    const wait = uploadZoneWait(sent, 9_500);
    expect(uploadZoneWait(sent, 9_500 + wait)).toBe(0);
    expect(Math.abs(uploadZoneWait(sent, 9_500 + 5_000) - (wait - 5_000))).toBeLessThanOrEqual(1);
  });
});
