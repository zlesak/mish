import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

/**
 * The main entry is what a remote (editor, player) downloads: PLAN-M3-DETAIL M3-2 sets ≤ 6 kB gzip, without zod.
 * Bundled and minified like the route budgets (gzip -9). It must not carry grading or the attempt (S4).
 */
const MAIN_GZIP_BUDGET = 6_000;

async function bundle(entry: string): Promise<{ gzip: number; text: string }> {
  const result = await build({
    entryPoints: [path.join(import.meta.dirname, '../src', entry)],
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
  });
  const text = result.outputFiles.map((f) => f.text).join('');
  return { gzip: gzipSync(text, { level: 9 }).length, text };
}

describe('size of @mish/quiz-core', () => {
  it(`main entry ≤ ${MAIN_GZIP_BUDGET} B gzip, no zod, no grading`, async () => {
    const main = await bundle('index.ts');
    const attempt = await bundle('attempt/index.ts');
    const grading = await bundle('grading/index.ts');
    console.info(
      `@mish/quiz-core: ${main.gzip} B, /attempt: ${attempt.gzip} B, /grading: ${grading.gzip} B (gzip -9, server-only entries for information)`,
    );
    expect(main.gzip).toBeLessThanOrEqual(MAIN_GZIP_BUDGET);
    expect(main.text).not.toMatch(/zod|ZodError/);
    // grading's outcome names and the plan's letters exist only in the server entries
    expect(main.text).not.toMatch(/unanswered|fromCharCode/);
    expect(grading.text).toMatch(/unanswered/);
  }, 30_000);
});
