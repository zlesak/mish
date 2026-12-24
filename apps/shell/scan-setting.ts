import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The build constant of the landing page's scan (src/landing/scan.ts): `scan.json` of the `MISH_LANDING_SCAN` folder.
 * Turbo's cache key holds the folder's path, not its contents: after a change of the files build with
 * `TURBO_FORCE=true`, or the earlier build comes back from the cache.
 */
export function scanDefine(): Record<string, string> {
  const folder = process.env['MISH_LANDING_SCAN'];
  const manifest = folder ? readFileSync(path.join(folder, 'scan.json'), 'utf8') : 'null';
  return { __MISH_LANDING_SCAN__: JSON.stringify(JSON.parse(manifest)) };
}
