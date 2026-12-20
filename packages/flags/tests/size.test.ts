import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { FLAGS } from '../src/flags.js';

/**
 * The shell loads @mish/flags/web (with the OpenFeature web SDK) on every route, so it counts against the shared-JS
 * budget per route (W8, nfr.md; raised to 245 kB for the web SDK, user decision in M1 round 2, W10 updates nfr.md).
 * Bundled and minified with React external (shared singleton), gzip -9 like the route budgets.
 */
const FLAGS_WEB_GZIP_BUDGET = 9_000;

describe('size of @mish/flags/web (shared JS of every route)', () => {
  it(`stays within ${FLAGS_WEB_GZIP_BUDGET} B gzip with the OpenFeature web SDK`, async () => {
    const result = await build({
      entryPoints: [path.join(import.meta.dirname, '../src/web.ts')],
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      external: ['react'],
      write: false,
    });
    const size = gzipSync(result.outputFiles[0]!.contents, { level: 9 }).length;
    console.info(`@mish/flags/web: ${size} B gzip -9`);
    expect(size).toBeLessThanOrEqual(FLAGS_WEB_GZIP_BUDGET);
    // Server-only flags (web: false) and their texts never reach the shared JS of every route (web-flags.ts).
    const code = result.outputFiles[0]!.text;
    for (const [name, def] of Object.entries(FLAGS)) {
      if (def.web) expect(code).toContain(name);
      else {
        expect(code).not.toContain(name);
        expect(code).not.toContain(def.description);
      }
    }
  });
});
