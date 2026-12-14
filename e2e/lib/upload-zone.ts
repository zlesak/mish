// The gateway's `upload` rate zone (infra/nginx/templates/default.conf.template) as the seed spends it. One bucket per
// address serves the model uploads, createModel, chapter images (burst 40 each) and the Moodle import (burst 5): the
// warm-up seed sends 16 requests into it in ~10 s (3 models × 4 files + createModel, one chapter image). That is fine
// for its own locations, but leaves an excess above the import's burst, so an import in the next ~13 s is answered
// 429 by nginx (PV-12: `chapter-import.spec` as the first test after the warm-up failed on every first attempt). The
// seed therefore notes its requests here and waits, once, until nginx would accept an import again.
// upload-zone.test.ts pins the constants to the template.

export const UPLOAD_ZONE = {
  /** `rate=30r/m`. */
  ratePerSecond: 0.5,
  /** The smallest `burst` of a location in the zone (the Moodle import). */
  smallestBurst: 5,
  /** Extra time after the computed drain (clock differences between the runner and the gateway). */
  marginMs: 1_000,
} as const;

const sent: number[] = [];

/** Records one request sent into the upload zone (now). */
export function noteUploadZoneRequest(at = Date.now()): void {
  sent.push(at);
}

/**
 * How long (ms) from `now` until every location of the zone accepts a request again, after the requests sent at
 * `times` (ms, ascending): nginx's leaky bucket (ngx_http_limit_req_module) – the first request sets the excess to 0,
 * each later one drains `rate × elapsed` and adds 1; a request is refused when that sum exceeds the burst.
 */
export function uploadZoneWait(times: readonly number[], now: number): number {
  if (times.length === 0) return 0;
  const perMs = UPLOAD_ZONE.ratePerSecond / 1000;
  let excess = 0;
  for (let i = 1; i < times.length; i++) excess = Math.max(0, excess - perMs * (times[i]! - times[i - 1]!)) + 1;
  const current = Math.max(0, excess - perMs * (now - times[times.length - 1]!));
  const allowed = UPLOAD_ZONE.smallestBurst - 1; // the next request adds 1 and must stay within the burst
  if (current <= allowed) return 0;
  return Math.ceil((current - allowed) / perMs) + UPLOAD_ZONE.marginMs;
}

/** Waits until the zone accepts an import again (after the requests noted in this process); returns the wait in ms. */
export async function settleUploadZone(): Promise<number> {
  const wait = uploadZoneWait(sent, Date.now());
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  return wait;
}
