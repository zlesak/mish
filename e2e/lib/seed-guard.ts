// The guard of the seeded chapter (#463): read-only scenarios (kapitoly-cteni.feature, chapters-reader.spec.ts, the
// route sweep, perf) read the chapter the warm-up seeded (`seed:chapter`, lib/seed-chapter.ts) and rely on it as
// seeded: subchapter 4 on the model the warm-up unpublished ("Model teď není dostupný"). A test that saves it instead of
// a chapter of its own makes the suite depend on order, and the stack stays broken until it is seeded again.
//
// Two checks. The warm-up (setup/warm-up.setup.ts) reads the chapter and its draft model after seeding: a stack whose
// seed no longer serves the readers fails there at once ("seed the stack again"), and it records a baseline for this
// run. The teardown of the warm-up (setup/seed-guard.teardown.ts) reads them again after every project that used the
// warm-up: every versioned write of a chapter (save, publish, unpublish, owner, restore, import) raises its version, so
// a version other than the baseline is a write during this run. The logic here is pure and unit-tested
// (seed-guard.test.ts); the file I/O is in seed-guard-io.ts.
import { SEED_CHAPTER_NAME, SEED_SUBCHAPTER_IDS } from './seed-chapter';

/** The seeded chapter's version as the seeder leaves it on a fresh stack: created (1), then published (2). */
export const SEED_CHAPTER_VERSION = 2;

/** What the guard reads of the chapter (getChapter). */
export interface SeedChapterView {
  version: number;
  state: string;
  name: string;
  updated?: string | null;
  subchapterModels?: readonly { headingBlockId: string; modelId: string }[] | null;
}

/** What the guard reads of the seed's draft model (getModel): it must stay unpublished. */
export interface SeedModelView {
  state: string;
  updated?: string | null;
}

/**
 * The baseline file of one engine's warm-up (in e2e/.auth): one per browser, so a warm-up of another engine that fails
 * after clearing its own baseline does not switch off this engine's guard.
 */
export function baselineFileName(browserName: string): string {
  if (!/^[a-z][a-z0-9-]*$/.test(browserName)) throw new Error(`seed guard: unexpected browser name "${browserName}"`);
  return `seed-guard-baseline-${browserName}.json`;
}

/** What the warm-up records for this run and the teardown compares with. */
export interface SeedBaseline {
  /** The stack the baseline belongs to (BASE_URL): a baseline of another stack is not this run's. */
  baseURL: string;
  chapterId: string;
  version: number;
  /** The model of subchapter 4, unpublished by the seeder. */
  draftModelId: string;
  recordedAt: string;
}

/** Heading ids of the seeded subchapters with a model of their own: s3 (the second model), s4 (the unpublished one). */
const SEED_SUBCHAPTER_MODEL_IDS = [SEED_SUBCHAPTER_IDS[2], SEED_SUBCHAPTER_IDS[3]] as const;

/** The model id subchapter 4 links to, or null. */
export const draftModelIdOf = (chapter: SeedChapterView): string | null =>
  chapter.subchapterModels?.find((s) => s.headingBlockId === SEED_SUBCHAPTER_IDS[3])?.modelId ?? null;

/**
 * What the readers need of the seed and it lacks: the chapter published under its name, subchapter models on exactly
 * s3 and s4, and the model of s4 (`draftModelId`, when known) still unpublished. Empty = the readers are served.
 */
export function readerProblems(
  chapter: SeedChapterView,
  draftModel: SeedModelView | null,
  draftModelId: string | null = null,
): string[] {
  const problems: string[] = [];
  if (chapter.state !== 'published') problems.push(`state ${chapter.state}, not published`);
  if (chapter.name !== SEED_CHAPTER_NAME) problems.push(`name "${chapter.name}", not "${SEED_CHAPTER_NAME}"`);
  const headings = (chapter.subchapterModels ?? []).map((s) => s.headingBlockId).sort();
  const wanted = [...SEED_SUBCHAPTER_MODEL_IDS].sort();
  if (headings.join(',') !== wanted.join(','))
    problems.push(`subchapter models on [${headings.join(', ')}], not on [${wanted.join(', ')}]`);
  const linked = draftModelIdOf(chapter);
  if (draftModelId !== null && linked !== null && linked !== draftModelId)
    problems.push(`subchapter 4 on model ${linked}, not on the seed's draft model ${draftModelId}`);
  if (draftModel === null) problems.push('the draft model of subchapter 4 cannot be read');
  else if (draftModel.state !== 'draft') problems.push(`the draft model of subchapter 4 is ${draftModel.state}`);
  return problems;
}

/** The teardown's check: a write during this run (version ≠ baseline) and anything the readers lost. */
export function seedChapterProblems(
  chapter: SeedChapterView,
  draftModel: SeedModelView | null,
  baseline: Pick<SeedBaseline, 'version' | 'draftModelId'>,
): string[] {
  return [
    ...(chapter.version !== baseline.version
      ? [`version ${chapter.version}, ${baseline.version} at the warm-up: written during this run`]
      : []),
    ...readerProblems(chapter, draftModel, baseline.draftModelId),
  ];
}

/** At the warm-up: a reused seed written before this run but still serving the readers is only worth a warning. */
export function staleVersionWarning(chapter: SeedChapterView): string | null {
  return chapter.version === SEED_CHAPTER_VERSION
    ? null
    : `[e2e][seed-guard] the seeded chapter has version ${chapter.version}, not ${SEED_CHAPTER_VERSION}: it was ` +
        'written before this run (the readers are still served; the guard compares with this version)';
}

/** The warm-up's failure: the reused seed no longer serves the readers. */
export function brokenSeedMessage(id: string, problems: readonly string[]): string {
  return [
    `The seeded chapter ${id} on this stack no longer serves the read-only scenarios (#463), before this run started:`,
    ...problems.map((p) => `- ${p}`),
    'Something wrote it earlier (a run, a manual check). Create the stack again (e2e/scripts/stack.sh down, then up): ' +
      'the warm-up reuses the seed and cannot repair it.',
  ].join('\n');
}

/**
 * The teardown's failure, led by what changed and when: the chapter (a version other than the baseline: written during
 * this run, last at its `updated`), or only its draft model (same chapter version: the model was published or changed,
 * at the model's own `updated`).
 */
export function seedChapterReport(
  id: string,
  chapter: SeedChapterView,
  draftModel: SeedModelView | null,
  baseline: Pick<SeedBaseline, 'version' | 'recordedAt' | 'draftModelId'>,
  problems: readonly string[],
): string {
  const lead =
    chapter.version !== baseline.version
      ? `The seeded chapter ${id} was written during this run, last at ${chapter.updated ?? 'an unknown time'} ` +
        `(version ${baseline.version} at the warm-up, ${baseline.recordedAt}; now ${chapter.version}).`
      : `The draft model ${baseline.draftModelId} of the seeded chapter ${id} changed during this run, last at ` +
        `${draftModel?.updated ?? 'an unknown time'} (the chapter itself is still version ${chapter.version}, as at ` +
        `the warm-up, ${baseline.recordedAt}).`;
  return [
    `${lead} The test that ran at that time is the writer: test-results/results.json has each test’s startTime and ` +
      'duration (#463).',
    ...problems.map((p) => `- ${p}`),
    'Read-only scenarios such as kapitoly-cteni.feature depend on it as the warm-up seeded it. A test that writes a ' +
      'chapter or a model must create its own (lib/editor.ts createOwnChapter, lib/chapters.ts ownChapterFixture, ' +
      'lib/api.ts createChapterViaApi and createModelViaApi). The stack keeps the change: create it again ' +
      '(stack.sh down, then up) before the next run.',
  ].join('\n');
}

/**
 * Whether the teardown has this run's baseline to compare with: recorded by a warm-up of this stack for the chapter
 * the seed file names. Otherwise (the warm-up failed before seeding, a seed file of an older stack) the guard skips.
 */
export function baselineFor(
  baseline: SeedBaseline | null,
  chapterId: string | undefined,
  baseURL: string,
): SeedBaseline | null {
  if (!baseline || !chapterId) return null;
  return baseline.chapterId === chapterId && baseline.baseURL === baseURL ? baseline : null;
}
