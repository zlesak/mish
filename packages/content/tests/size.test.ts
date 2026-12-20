import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

/**
 * @mish/content and @mish/content/react are loaded on every route with chapter content (shared MF modules, PLAN M2
 * §5 route budgets); the estimate in PLAN-M2-DETAIL is ≤ 15 kB gzip for both. Bundled and minified like the route
 * budgets (gzip -9), React and the core external for the renderer (shared singletons), CSS left out (a separate
 * file). The schema entry (zod) is measured too, but it is not on the reader's route.
 */
const CONTENT_GZIP_BUDGET = 15_000;

async function gzipSize(entry: string, external: string[]): Promise<{ js: number; css: number; text: string }> {
  const result = await build({
    entryPoints: [path.join(import.meta.dirname, '../src', entry)],
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    external,
    // The CSS Module becomes a separate file (as in the apps' build); measured apart from the JS.
    loader: { '.module.css': 'local-css' },
    outdir: path.join(import.meta.dirname, '../dist/size'),
    write: false,
  });
  const size = (ext: string) =>
    result.outputFiles
      .filter((f) => f.path.endsWith(ext))
      .reduce((sum, f) => sum + gzipSync(f.contents, { level: 9 }).length, 0);
  const text = result.outputFiles
    .filter((f) => f.path.endsWith('.js'))
    .map((f) => f.text)
    .join('');
  return { js: size('.js'), css: size('.css'), text };
}

describe('size of @mish/content', () => {
  it(`core + react stay within ${CONTENT_GZIP_BUDGET} B gzip; schema (zod) is reported`, async () => {
    const core = await gzipSize('index.ts', []);
    const react = await gzipSize('react/index.ts', ['react', 'react/jsx-runtime', '@mish/content']);
    const schema = await gzipSize('schema/index.ts', []);
    console.info(
      `@mish/content: ${core.js} B, /react: ${react.js} B JS + ${react.css} B CSS, together ${core.js + react.js} B JS; ` +
        `/schema with zod: ${schema.js} B (gzip -9)`,
    );
    expect(core.js + react.js).toBeLessThanOrEqual(CONTENT_GZIP_BUDGET);
    // DEVCR-M2-11 F7: the SVG whitelist is server-only; the reader's core carries only the size and prefix check.
    expect(core.text).not.toMatch(/linearGradient|foreignObject|markup declaration/);
    expect(schema.text).toMatch(/linearGradient/);
  }, 30_000);
});
