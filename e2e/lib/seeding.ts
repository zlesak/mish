// Seeding the stack (lib/seed.ts): one item per kind through the API, in one serial step of the warm-up, reused
// within a run when its recorded id still answers (idempotent). A failure throws: on a stack the suite never falls
// back to a stand-in id. `chapter` (M2-8) comes after `model`, which it uses.
import type { APIRequestContext } from '@playwright/test';
import { apiAs, createModelViaApi } from './api';
import { SEED_CHAPTER_MODELS, SEED_CHAPTER_NAME, seedChapterInput } from './seed-chapter';
import type { TestUser } from './keycloak';
import { readSeed, SEED_MODEL_NAME, seedKinds, writeSeed, type SeedKind } from './seed';

interface Seeder {
  user: TestUser;
  /** The recorded item still exists as the seed (right name and state, readable by its user). */
  exists: (api: APIRequestContext, id: string) => Promise<boolean>;
  create: (api: APIRequestContext) => Promise<string>;
}

const seeders: Record<SeedKind, Seeder> = {
  model: {
    user: 'alice',
    exists: async (api, id) => {
      const response = await api.get(`/api/models/${encodeURIComponent(id)}`);
      if (!response.ok()) return false;
      const model = (await response.json()) as { name?: string; state?: string };
      // Still published: an unpublished seed would be a 404 for bart's sweep.
      return model.name === SEED_MODEL_NAME && model.state === 'published';
    },
    create: (api) => createModelViaApi(api, { name: SEED_MODEL_NAME, publish: true }),
  },
  chapter: {
    user: 'alice',
    exists: async (api, id) => {
      const response = await api.get(`/api/chapters/${encodeURIComponent(id)}`);
      if (!response.ok()) return false;
      const chapter = (await response.json()) as { name?: string; state?: string };
      return chapter.name === SEED_CHAPTER_NAME && chapter.state === 'published';
    },
    create: createSeedChapter,
  },
};

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as T;
}

/**
 * The seeded chapter (lib/seed-chapter.ts): over the seeded model (its areas texture for the area link), plus a model
 * of subchapter 3 and one of subchapter 4 that is unpublished once the chapter is published (publishing needs every
 * model published, MODEL_NOT_PUBLISHED).
 */
async function createSeedChapter(api: APIRequestContext): Promise<string> {
  const mainId = readSeed().model;
  if (!mainId) throw new Error('seed chapter: no seeded model (the model kind is seeded first)');
  const main = await ok<{ otherTextures: { id: string }[] }>(await api.get(`/api/models/${mainId}`), 'seeded model');
  const areasTextureId = main.otherTextures[0]?.id;
  if (!areasTextureId) throw new Error('seed chapter: the seeded model has no areas texture');
  const second = await createModelViaApi(api, { name: SEED_CHAPTER_MODELS.second, publish: true });
  const draft = await createModelViaApi(api, { name: SEED_CHAPTER_MODELS.draft, publish: true });
  const created = await ok<{ id: string; version: number }>(
    await api.post('/api/chapters', {
      data: seedChapterInput({ main: { id: mainId, areasTextureId }, second, draft }),
    }),
    'create seed chapter',
  );
  await ok(await api.post(`/api/chapters/${created.id}/publish`, { data: { version: created.version } }), 'publish');
  const { version } = await ok<{ version: number }>(await api.get(`/api/models/${draft}`), 'draft model');
  await ok(await api.post(`/api/models/${draft}/unpublish`, { data: { version } }), 'unpublish the draft model');
  return created.id;
}

/** Seeds every kind in order; returns what was created or reused. */
export async function seedStack(): Promise<Record<string, { id: string; reused: boolean }>> {
  const done: Record<string, { id: string; reused: boolean }> = {};
  for (const kind of seedKinds) {
    const seeder = seeders[kind];
    const api = await apiAs(seeder.user);
    try {
      const known = readSeed()[kind];
      if (known && (await seeder.exists(api, known))) {
        done[kind] = { id: known, reused: true };
        continue;
      }
      const id = await seeder.create(api);
      writeSeed(kind, id);
      done[kind] = { id, reused: false };
    } finally {
      await api.dispose();
    }
  }
  return done;
}
