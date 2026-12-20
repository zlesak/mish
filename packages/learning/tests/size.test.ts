import path from 'node:path';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

/**
 * R78: the collector is at most 3 kB gzip, and what a remote imports statically (index.ts) does not contain it: the
 * collector is its own chunk, fetched only with `analytics.client` on. React, @mish/auth and @mish/flags are the
 * page's MF singletons (external here, as in the remotes). Bundled and minified, gzip -9 like the route budgets.
 */
const LEARNING_GZIP_BUDGET = 3_000;

async function chunks(): Promise<{ entry: Uint8Array; lazy: Uint8Array[] }> {
  const result = await build({
    entryPoints: [path.join(import.meta.dirname, '../src/index.ts')],
    bundle: true,
    splitting: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    outdir: 'out',
    write: false,
    external: ['react', '@mish/auth', '@mish/flags/web'],
  });
  const files = result.outputFiles.filter((f) => f.path.endsWith('.js'));
  const entry = files.find((f) => path.basename(f.path) === 'index.js')!;
  return { entry: entry.contents, lazy: files.filter((f) => f !== entry).map((f) => f.contents) };
}

const gz = (bytes: Uint8Array) => gzipSync(bytes, { level: 9 }).length;

describe('size of @mish/learning (R78)', () => {
  it(`R78: entry + collector stay within ${LEARNING_GZIP_BUDGET} B gzip`, async () => {
    const { entry, lazy } = await chunks();
    const total = gz(entry) + lazy.reduce((sum, c) => sum + gz(c), 0);
    console.info(`@mish/learning: entry ${gz(entry)} B + collector ${lazy.map(gz).join('+')} B gzip -9 = ${total} B`);
    expect(total).toBeLessThanOrEqual(LEARNING_GZIP_BUDGET);
  });

  it('R78: the collector is a separate (lazy) chunk; the static entry has no send code', async () => {
    const { entry, lazy } = await chunks();
    expect(lazy).toHaveLength(1);
    const text = new TextDecoder().decode(entry);
    expect(text).not.toContain('keepalive');
    expect(new TextDecoder().decode(lazy[0])).toContain('keepalive');
  });

  it('R78 / AN-8: what the shell imports (./signal) is a few hundred bytes with no collector, no React and no request', async () => {
    const result = await build({
      entryPoints: [path.join(import.meta.dirname, '../src/signal.ts')],
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      write: false,
    });
    const text = result.outputFiles[0]!.text;
    expect(gz(result.outputFiles[0]!.contents)).toBeLessThanOrEqual(300);
    expect(text).not.toMatch(/keepalive|fetch|react|import\(/);
  });

  it('R79: no storage API anywhere in the package source (memory only, no IndexedDB)', () => {
    for (const file of ['index.ts', 'collector.ts', 'signal.ts']) {
      const source = readFileSync(path.join(import.meta.dirname, '../src', file), 'utf8').replace(
        /\/\/.*$|\/\*[\s\S]*?\*\//gm,
        '',
      );
      expect(source, file).not.toMatch(/indexedDB|localStorage|sessionStorage|document\.cookie|sendBeacon/);
    }
  });
});
