// What the chapters specs and steps read (M2-8): the chapter the warm-up seeded (`seed:chapter`, lib/seeding.ts and
// lib/seed-chapter.ts) and a draft chapter of the test's own, created through the API (a chapter write is not an
// upload, so nginx's upload limit does not apply) and deleted afterwards.
import { randomUUID } from 'node:crypto';
import type { TestUser } from './keycloak';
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

/**
 * The reader opens a chapter without `?podkapitola=` on the last subchapter its user read (CH-031, #88), and every visit
 * moves that. A test that opens the seeded chapter and expects its first subchapter puts the user back there first.
 */
export async function resetReadingProgress(reading: ReadingFixture, user: TestUser): Promise<void> {
  const api = await apiAs(user);
  try {
    const response = await api.put(`/api/chapters/${reading.published.id}/reading-progress`, {
      data: { subchapterId: reading.subchapterIds[0], read: false },
    });
    if (!response.ok()) throw new Error(`reset reading progress: ${response.status()} ${await response.text()}`);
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

/** A published chapter of the test's own for reading progress (#88): nobody else reads it, so its progress is the test's. */
export interface OwnChapter {
  id: string;
  name: string;
  version: number;
  /** Subchapter titles and heading ids, in order. */
  subchapters: readonly string[];
  subchapterIds: readonly string[];
}

const OWN_SUBCHAPTERS = ['Úvod do kostí', 'Lebka', 'Páteř'] as const;
const OWN_SUBCHAPTER_IDS = ['o1', 'o2', 'o3'] as const;

/** alice's published chapter with three short subchapters (each fits one screen, so its end is in view at once). */
export async function ownChapterFixture(): Promise<OwnChapter> {
  const { model } = readSeed();
  if (!model) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  const name = `Kapitola k postupu čtení (e2e) ${process.pid}-${Date.now()}`;
  const api = await apiAs('alice');
  try {
    const blocks = OWN_SUBCHAPTERS.flatMap((title, i) => [
      { id: OWN_SUBCHAPTER_IDS[i], type: 'header', data: { text: title, level: 1 } },
      { id: `odstavec${i + 1}`, type: 'paragraph', data: { text: `Text podkapitoly ${i + 1}.` } },
    ]);
    const created = await api.post('/api/chapters', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { name, content: { blocks }, mainModelId: model },
    });
    if (!created.ok()) throw new Error(`create own chapter: ${created.status()} ${await created.text()}`);
    const { id, version } = (await created.json()) as { id: string; version: number };
    const published = await api.post(`/api/chapters/${id}/publish`, { data: { version } });
    if (!published.ok()) throw new Error(`publish own chapter: ${published.status()} ${await published.text()}`);
    const after = (await published.json()) as { chapter: { version: number } };
    return {
      id,
      name,
      version: after.chapter.version,
      subchapters: OWN_SUBCHAPTERS,
      subchapterIds: OWN_SUBCHAPTER_IDS,
    };
  } finally {
    await api.dispose();
  }
}

/** Deletes it (the progress of its readers goes with it). */
export async function disposeOwnChapter(own: OwnChapter | undefined): Promise<void> {
  if (!own) return;
  const api = await apiAs('alice');
  try {
    await deleteChapterViaApi(api, own);
  } finally {
    await api.dispose();
  }
}
