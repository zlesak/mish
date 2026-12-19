import { describe, expect, it } from 'vitest';
import { SEED_CHAPTER_NAME } from './seed-chapter';
import {
  baselineFileName,
  baselineFor,
  brokenSeedMessage,
  readerProblems,
  SEED_CHAPTER_VERSION,
  seedChapterProblems,
  seedChapterReport,
  staleVersionWarning,
  type SeedBaseline,
  type SeedChapterView,
} from './seed-guard';

const seeded: SeedChapterView = {
  version: 2,
  state: 'published',
  name: SEED_CHAPTER_NAME,
  updated: '2026-12-18T23:08:10.000Z',
  subchapterModels: [
    { headingBlockId: 's3', modelId: 'm-second' },
    { headingBlockId: 's4', modelId: 'm-draft' },
  ],
};
const draft = { state: 'draft' };
const baseline: SeedBaseline = {
  baseURL: 'https://localhost:9543',
  chapterId: 'c1',
  version: 2,
  draftModelId: 'm-draft',
  recordedAt: '2026-12-18T23:08:12.000Z',
};

describe('readers of the seeded chapter (#463)', () => {
  it('the seed as the seeder leaves it serves them, in any order of the subchapter models', () => {
    expect(SEED_CHAPTER_VERSION).toBe(2);
    expect(readerProblems(seeded, draft)).toEqual([]);
    expect(readerProblems({ ...seeded, subchapterModels: [...seeded.subchapterModels!].reverse() }, draft)).toEqual([]);
  });

  it('subchapter 4 without its model (the issue)', () => {
    expect(readerProblems({ ...seeded, subchapterModels: [seeded.subchapterModels![0]!] }, draft)).toEqual([
      'subchapter models on [s3], not on [s3, s4]',
    ]);
  });

  it('an extra subchapter model is a change too (equality, not a subset)', () => {
    const extra = [{ headingBlockId: 's1', modelId: 'm-second' }, ...seeded.subchapterModels!];
    expect(readerProblems({ ...seeded, subchapterModels: extra }, draft)).toEqual([
      'subchapter models on [s1, s3, s4], not on [s3, s4]',
    ]);
  });

  it('the draft model published again, or gone', () => {
    expect(readerProblems(seeded, { state: 'published' })).toEqual(['the draft model of subchapter 4 is published']);
    expect(readerProblems(seeded, null)).toEqual(['the draft model of subchapter 4 cannot be read']);
  });

  it('subchapter 4 moved to another model than the recorded draft model', () => {
    expect(readerProblems(seeded, draft, 'm-other')).toEqual([
      "subchapter 4 on model m-draft, not on the seed's draft model m-other",
    ]);
  });

  it('unpublished, renamed, without subchapter models', () => {
    expect(readerProblems({ ...seeded, state: 'draft', name: 'Jiná', subchapterModels: null }, draft)).toEqual([
      'state draft, not published',
      `name "Jiná", not "${SEED_CHAPTER_NAME}"`,
      'subchapter models on [], not on [s3, s4]',
    ]);
  });
});

describe('the teardown: a write during this run', () => {
  it('the same version as the baseline and readers served: nothing', () => {
    expect(seedChapterProblems(seeded, draft, baseline)).toEqual([]);
  });

  it('compared with the baseline, not with 2: a seed written before the run (version 4) passes', () => {
    expect(seedChapterProblems({ ...seeded, version: 4 }, draft, { ...baseline, version: 4 })).toEqual([]);
  });

  it('any other version is a write, above or below the baseline', () => {
    expect(seedChapterProblems({ ...seeded, version: 3 }, draft, baseline)).toEqual([
      'version 3, 2 at the warm-up: written during this run',
    ]);
    expect(seedChapterProblems({ ...seeded, version: 1 }, draft, baseline)).toEqual([
      'version 1, 2 at the warm-up: written during this run',
    ]);
  });

  it('the issue: three writes, subchapter 4 lost its model', () => {
    const changed = { ...seeded, version: 5, subchapterModels: [seeded.subchapterModels![0]!] };
    expect(seedChapterProblems(changed, draft, baseline)).toEqual([
      'version 5, 2 at the warm-up: written during this run',
      'subchapter models on [s3], not on [s3, s4]',
    ]);
  });

  it('the draft model republished during the run (no chapter version change) is caught', () => {
    expect(seedChapterProblems(seeded, { state: 'published' }, baseline)).toEqual([
      'the draft model of subchapter 4 is published',
    ]);
  });

  it('the report leads with the time of the last write, then the problems and what to do', () => {
    const changed = { ...seeded, version: 5, updated: '2026-12-18T23:16:16.000Z' };
    const report = seedChapterReport('c1', changed, draft, baseline, seedChapterProblems(changed, draft, baseline));
    const lines = report.split('\n');
    expect(lines[0]).toContain('The seeded chapter c1 was written during this run, last at 2026-12-18T23:16:16.000Z');
    expect(lines[0]).toContain('version 2 at the warm-up, 2026-12-18T23:08:12.000Z; now 5');
    expect(lines[1]).toBe('- version 5, 2 at the warm-up: written during this run');
    expect(lines.at(-1)).toContain('createOwnChapter');
  });
  it('only the draft model changed (same chapter version): the report says so, at the model’s own time', () => {
    const republished = { state: 'published', updated: '2026-12-18T23:12:00.000Z' };
    const problems = seedChapterProblems(seeded, republished, baseline);
    const report = seedChapterReport('c1', seeded, republished, baseline, problems);
    const lines = report.split('\n');
    expect(lines[0]).toContain(
      'The draft model m-draft of the seeded chapter c1 changed during this run, last at 2026-12-18T23:12:00.000Z',
    );
    expect(lines[0]).toContain('the chapter itself is still version 2');
    expect(report).not.toContain('was written during this run');
    expect(lines[1]).toBe('- the draft model of subchapter 4 is published');
  });

  it('the draft model unreadable, chapter unchanged: no time is invented', () => {
    const report = seedChapterReport('c1', seeded, null, baseline, seedChapterProblems(seeded, null, baseline));
    expect(report).toContain('changed during this run, last at an unknown time');
  });
});

describe('the warm-up and the baseline', () => {
  it('a reused seed above version 2 is only a warning', () => {
    expect(staleVersionWarning(seeded)).toBeNull();
    expect(staleVersionWarning({ ...seeded, version: 4 })).toMatch(/version 4, not 2: it was written before this run/);
  });

  it('a seed that no longer serves the readers: a message to create the stack again', () => {
    const message = brokenSeedMessage('c1', ['subchapter models on [s3], not on [s3, s4]']);
    expect(message).toContain('before this run started');
    expect(message).toContain('- subchapter models on [s3], not on [s3, s4]');
    expect(message).toContain('stack.sh down, then up');
  });

  it('one baseline file per engine, named by the browser', () => {
    expect(baselineFileName('chromium')).toBe('seed-guard-baseline-chromium.json');
    expect(baselineFileName('firefox')).not.toBe(baselineFileName('webkit'));
    expect(() => baselineFileName('../x')).toThrow(/unexpected browser name/);
  });

  it('only a baseline of this stack and of the seeded chapter counts; else the guard skips', () => {
    expect(baselineFor(baseline, 'c1', 'https://localhost:9543')).toBe(baseline);
    expect(baselineFor(null, 'c1', 'https://localhost:9543')).toBeNull();
    expect(baselineFor(baseline, undefined, 'https://localhost:9543')).toBeNull();
    expect(baselineFor(baseline, 'c-older-stack', 'https://localhost:9543')).toBeNull();
    expect(baselineFor(baseline, 'c1', 'https://localhost:9443')).toBeNull();
  });
});
