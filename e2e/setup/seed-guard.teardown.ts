// Teardown of the warm-up (#463): after every project that used the seed, the seeded chapter must still be as the
// warm-up recorded it for this run (lib/seed-guard.ts): the same version (no write during the run), still published
// with subchapter 4 on its draft model, and that model still unpublished. Read-only scenarios (kapitoly-cteni.feature)
// depend on it. Two reads as alice (the owner). Without this run's baseline (the warm-up failed before seeding, or a
// seed file of another stack) there is nothing to compare: skipped.
import { test as teardown } from '@playwright/test';
import { apiAs, stackUrl } from '../lib/api';
import { readSeed } from '../lib/seed';
import { baselineFor, seedChapterProblems, seedChapterReport } from '../lib/seed-guard';
import { readBaseline, readSeedState } from '../lib/seed-guard-io';

teardown('the seeded chapter is as the warm-up recorded it', { tag: ['@stack'] }, async ({ browserName }) => {
  const baseline = baselineFor(readBaseline(browserName), readSeed().chapter, stackUrl());
  teardown.skip(!baseline, 'no baseline of this run: the warm-up did not record one');
  const alice = await apiAs('alice');
  try {
    const { chapter, draftModel } = await readSeedState(alice, baseline!.chapterId, baseline!.draftModelId);
    const problems = seedChapterProblems(chapter, draftModel, baseline!);
    if (problems.length > 0)
      throw new Error(seedChapterReport(baseline!.chapterId, chapter, draftModel, baseline!, problems));
  } finally {
    await alice.dispose();
  }
});
