import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

/**
 * The shell loads the collector on every route, so it counts against the 225 kB shared-JS budget per route (W8,
 * nfr.md). Bundled and minified with web-vitals, gzip -9 like the route budgets. Raise the budget only with a reason.
 */
const RUM_GZIP_BUDGET = 5_000;

async function gzipSize(entry: string): Promise<number> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
  });
  return gzipSync(result.outputFiles[0]!.contents, { level: 9 }).length;
}

describe('size of the RUM package (shared JS of every route)', () => {
  it(`stays within ${RUM_GZIP_BUDGET} B gzip with web-vitals`, async () => {
    const size = await gzipSize(path.join(import.meta.dirname, '../src/index.ts'));
    console.info(`@mish/rum: ${size} B gzip -9`);
    expect(size).toBeLessThanOrEqual(RUM_GZIP_BUDGET);
  });
});
