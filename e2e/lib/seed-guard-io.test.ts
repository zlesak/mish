// #463: the baseline files of the seed guard (lib/seed-guard-io.ts) in a temporary directory: one per engine, cleared
// at the start of a warm-up, written and read back.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { baselineFile, clearBaseline, readBaseline, writeBaseline } from './seed-guard-io';
import type { SeedBaseline } from './seed-guard';

const baseline: SeedBaseline = {
  baseURL: 'https://localhost:9543',
  chapterId: 'c1',
  version: 2,
  draftModelId: 'm-draft',
  recordedAt: '2026-12-18T23:08:12.000Z',
};
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'seed-guard-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('baseline files of the seed guard', () => {
  it('none before a warm-up recorded one', () => {
    expect(readBaseline('chromium', dir)).toBeNull();
  });

  it('a recorded baseline is read back by the same engine, in its own file', () => {
    writeBaseline('chromium', baseline, dir);
    expect(baselineFile('chromium', dir)).toBe(path.join(dir, 'seed-guard-baseline-chromium.json'));
    expect(readBaseline('chromium', dir)).toEqual(baseline);
  });

  it('clearing one engine’s baseline (its warm-up starting) leaves the other engines’ baselines', () => {
    writeBaseline('chromium', baseline, dir);
    writeBaseline('firefox', { ...baseline, version: 3 }, dir);
    clearBaseline('firefox', dir);
    expect(readBaseline('firefox', dir)).toBeNull();
    expect(readBaseline('chromium', dir)).toEqual(baseline);
    clearBaseline('webkit', dir); // nothing to clear: no error
  });
});
