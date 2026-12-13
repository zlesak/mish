import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PERF_A, PERF_A_TITLES } from './perf-split';

/** The titles of the top-level tests of specs/perf.spec.ts (`test(\n  '<title>'`). */
const titles = [
  ...readFileSync(path.resolve(import.meta.dirname, '../specs/perf.spec.ts'), 'utf8').matchAll(/^test\(\s*'([^']+)'/gm),
].map((m) => m[1]!);

describe('perf halves (#336)', () => {
  it('reads every perf test title', () => {
    expect(titles).toHaveLength(5);
  });

  it('perf-a matches exactly its three titles, one each; perf-b gets the other two', () => {
    const a = titles.filter((title) => PERF_A.test(title));
    expect(a).toHaveLength(PERF_A_TITLES.length);
    for (const start of PERF_A_TITLES)
      expect(
        a.filter((title) => title.startsWith(start)),
        start,
      ).toHaveLength(1);
    expect(titles.filter((title) => !PERF_A.test(title))).toHaveLength(2);
  });
});
