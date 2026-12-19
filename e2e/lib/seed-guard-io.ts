// The I/O of the seed guard (#463, lib/seed-guard.ts): the baseline file of this run and the reads of the seeded
// chapter and its draft model as alice (their owner).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import { apiAs, stackUrl } from './api';
import { readSeed, SEED_DIR } from './seed';
import {
  baselineFileName,
  brokenSeedMessage,
  draftModelIdOf,
  readerProblems,
  staleVersionWarning,
  type SeedBaseline,
  type SeedChapterView,
  type SeedModelView,
} from './seed-guard';

/** This engine's baseline file (lib/seed-guard.ts baselineFileName); `dir` for the unit test. */
export const baselineFile = (browserName: string, dir: string = SEED_DIR) =>
  path.join(dir, baselineFileName(browserName));

/** The warm-up forgets its engine's previous baseline before it seeds: a warm-up that fails leaves none. */
export function clearBaseline(browserName: string, dir: string = SEED_DIR): void {
  rmSync(baselineFile(browserName, dir), { force: true });
}

export function readBaseline(browserName: string, dir: string = SEED_DIR): SeedBaseline | null {
  const file = baselineFile(browserName, dir);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8')) as SeedBaseline;
}

export function writeBaseline(browserName: string, baseline: SeedBaseline, dir: string = SEED_DIR): void {
  mkdirSync(dir, { recursive: true });
  const file = baselineFile(browserName, dir);
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(baseline, null, 2)}\n`);
  renameSync(temporary, file);
}

/** The chapter and its draft model as the API shows them now (the model null when it cannot be read). */
export async function readSeedState(
  api: APIRequestContext,
  chapterId: string,
  draftModelId: string | null,
): Promise<{ chapter: SeedChapterView; draftModel: SeedModelView | null }> {
  const response = await api.get(`/api/chapters/${chapterId}`);
  if (!response.ok()) throw new Error(`the seeded chapter ${chapterId}: ${response.status()} ${await response.text()}`);
  const chapter = (await response.json()) as SeedChapterView;
  const modelId = draftModelId ?? draftModelIdOf(chapter);
  const model = modelId ? await api.get(`/api/models/${modelId}`) : null;
  const draftModel = model?.ok() ? ((await model.json()) as SeedModelView) : null;
  return { chapter, draftModel };
}

/**
 * After seeding (warm-up): a seed that no longer serves the readers fails here, before the suite; an older write that
 * left them served is a warning; then this run's baseline is recorded for the teardown.
 */
export async function recordSeedBaseline(browserName: string): Promise<void> {
  const chapterId = readSeed().chapter;
  if (!chapterId) throw new Error('seed guard: no seeded chapter after seeding');
  const alice = await apiAs('alice');
  try {
    const { chapter, draftModel } = await readSeedState(alice, chapterId, null);
    const problems = readerProblems(chapter, draftModel);
    if (problems.length > 0) throw new Error(brokenSeedMessage(chapterId, problems));
    const warning = staleVersionWarning(chapter);
    if (warning) console.warn(warning);
    writeBaseline(browserName, {
      baseURL: stackUrl(),
      chapterId,
      version: chapter.version,
      draftModelId: draftModelIdOf(chapter)!,
      recordedAt: new Date().toISOString(),
    });
  } finally {
    await alice.dispose();
  }
}
