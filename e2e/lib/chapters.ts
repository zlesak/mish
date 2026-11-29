// What the chapters specs and steps read (M2-8): the chapter the warm-up seeded (`seed:chapter`, lib/seeding.ts and
// lib/seed-chapter.ts) and a draft chapter of the test's own, created through the API (a chapter write is not an
// upload, so nginx's upload limit does not apply) and deleted afterwards.
import { apiAs, createChapterViaApi, deleteChapterViaApi } from './api';
import { readSeed, SEED_MODEL_NAME } from './seed';
import { SEED_CHAPTER_MODELS, SEED_CHAPTER_NAME, SEED_SUBCHAPTER_IDS, SEED_SUBCHAPTERS } from './seed-chapter';

export interface ReadingFixture {
  /** Distinguishes this run's draft from other workers' drafts (its name). */
  run: string;
  published: { id: string; name: string };
  draft: { id: string; name: string; version: number };
  subchapters: readonly string[];
  subchapterIds: readonly string[];
  /** Model names by role: the seeded model (main, subchapters 1–2), subchapter 3's, subchapter 4's (unpublished). */
  modelNames: { main: string; second: string; draft: string };
  /** The seeded model's id: the chapter's first model id (CH-017). */
  mainModelId: string;
}

/** The seeded chapter plus a fresh draft chapter of alice's (call `disposeReading` when done). */
export async function readingFixture(): Promise<ReadingFixture> {
  const { chapter, model } = readSeed();
  if (!chapter || !model) throw new Error('no seeded chapter or model: run the warm-up project first (lib/seed.ts)');
  const run = `${process.pid}-${Date.now()}`;
  const name = `Rozepsaná kapitola (e2e) ${run}`;
  const api = await apiAs('alice');
  try {
    const draft = await createChapterViaApi(api, { name, modelId: model });
    return {
      run,
      published: { id: chapter, name: SEED_CHAPTER_NAME },
      draft: { id: draft.id, name, version: draft.version },
      subchapters: SEED_SUBCHAPTERS,
      subchapterIds: SEED_SUBCHAPTER_IDS,
      modelNames: { main: SEED_MODEL_NAME, second: SEED_CHAPTER_MODELS.second, draft: SEED_CHAPTER_MODELS.draft },
      mainModelId: model,
    };
  } finally {
    await api.dispose();
  }
}

/** Deletes the test's draft chapter. */
export async function disposeReading(reading: ReadingFixture | undefined): Promise<void> {
  if (!reading) return;
  const api = await apiAs('alice');
  try {
    await deleteChapterViaApi(api, reading.draft);
  } finally {
    await api.dispose();
  }
}
