// Seeding the stack (lib/seed.ts): one item per kind through the API, in one serial step of the warm-up, reused
// within a run when its recorded id still answers (idempotent). A failure throws: on a stack the suite never falls
// back to a stand-in id. `chapter` (M2-8) comes after `model`, which it uses; `quiz` (M3-7) after `chapter`; `course`
// (PV-4) after `chapter`.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { SEED_IMAGE } from '../../scripts/seed/data.ts';
import { apiAs, createModelViaApi } from './api';
import { courseSeeder } from './courses';
import { groupSeeder, seedGroup, signInViaApi, studentId } from './groups';
import { areaIdIn, type TextureWithAreas } from './areas';
import { SEED_AREA, SEED_CHAPTER_MODELS, SEED_CHAPTER_NAME, seedChapterInput } from './seed-chapter';
import { quizInput, SEED_QUIZ_NAME } from './seed-quiz';
import { noteUploadZoneRequest, settleUploadZone } from './upload-zone';
import type { TestUser } from './keycloak';
import { readSeed, SEED_MODEL_NAME, seedKinds, writeSeed, type WarmUpSeedKind } from './seed';

// `seed:analytics` (AN-10) is seeded on demand by the exit of the analytics phase, not by the warm-up: it needs the
// synthetic students of perf/k6/create-users.sh (lib/seed-analytics.ts).
export { ensureAnalyticsSeed } from './seed-analytics';
// `seed:pv1` (PV-15) likewise, for the exit of "Po v1": the heatmap cell of ≥ 5 students and the chapter of 4 readers
// (lib/seed-pv1.ts).
export { ensurePv1Seed } from './seed-pv1';

export interface Seeder {
  user: TestUser;
  /** Listing the seed is found in by its exact name (when the recorded id is lost the stack still has it). */
  listing: '/api/models' | '/api/chapters' | '/api/quizzes' | '/api/groups' | '/api/courses';
  /** Name of the seed in that listing. */
  name: string;
  /** The recorded item still exists as the seed (right name and state, readable by its user). */
  exists: (api: APIRequestContext, id: string) => Promise<boolean>;
  create: (api: APIRequestContext) => Promise<string>;
}

export const seeders: Record<WarmUpSeedKind, Seeder> = {
  model: {
    user: 'alice',
    listing: '/api/models',
    name: SEED_MODEL_NAME,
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
    listing: '/api/chapters',
    name: SEED_CHAPTER_NAME,
    exists: async (api, id) => {
      const response = await api.get(`/api/chapters/${encodeURIComponent(id)}`);
      if (!response.ok()) return false;
      const chapter = (await response.json()) as { name?: string; state?: string };
      return chapter.name === SEED_CHAPTER_NAME && chapter.state === 'published';
    },
    create: createSeedChapter,
  },
  quiz: {
    user: 'alice',
    listing: '/api/quizzes',
    name: SEED_QUIZ_NAME,
    // Found by name in any state (alice sees drafts): a seed someone unpublished by hand is published again here,
    // never duplicated by a second seed with the same name (a strict-mode failure in the specs).
    exists: async (api, id) => {
      const response = await api.get(`/api/quizzes/${encodeURIComponent(id)}/summary`);
      if (!response.ok()) return false;
      const quiz = (await response.json()) as { name?: string; state?: string; version?: number };
      if (quiz.name !== SEED_QUIZ_NAME) return false;
      if (quiz.state !== 'published')
        await ok(
          await api.post(`/api/quizzes/${id}/publish`, { data: { version: quiz.version } }),
          'republish seed quiz',
        );
      return true;
    },
    create: createSeedQuiz,
  },
  // V11-8 (#120): alice's group with bart as its member, the detail the route sweep opens (`seed:group`).
  group: {
    user: groupSeeder.user,
    listing: groupSeeder.listing,
    name: groupSeeder.name,
    exists: groupSeeder.exists,
    create: createSeedGroup,
  },
  // PV-4 (#228): alice's published course with the seeded chapter, the page and editor the route sweep opens.
  course: courseSeeder,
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
  const main = await ok<{ otherTextures: TextureWithAreas[] }>(await api.get(`/api/models/${mainId}`), 'seeded model');
  const areasTextureId = main.otherTextures[0]?.id;
  if (!areasTextureId) throw new Error('seed chapter: the seeded model has no areas texture');
  const areaId = areaIdIn(main.otherTextures[0], SEED_AREA.color);
  const second = await createModelViaApi(api, { name: SEED_CHAPTER_MODELS.second, publish: true });
  const draft = await createModelViaApi(api, { name: SEED_CHAPTER_MODELS.draft, publish: true });
  // The picture is uploaded first: a chapter save refuses a data URL (CH-033, #234 T4).
  noteUploadZoneRequest();
  const { imageId } = await ok<{ imageId: string }>(
    await api.post('/api/chapters/images', {
      headers: { 'Idempotency-Key': randomUUID() },
      multipart: {
        file: { name: SEED_IMAGE.file.name, mimeType: SEED_IMAGE.file.type, buffer: SEED_IMAGE.file.bytes },
      },
    }),
    'upload seed chapter image',
  );
  const created = await ok<{ id: string; version: number }>(
    await api.post('/api/chapters', {
      data: seedChapterInput({ main: { id: mainId, areasTextureId, areaId }, second, draft, imageId }),
    }),
    'create seed chapter',
  );
  await ok(await api.post(`/api/chapters/${created.id}/publish`, { data: { version: created.version } }), 'publish');
  const { version } = await ok<{ version: number }>(await api.get(`/api/models/${draft}`), 'draft model');
  await ok(await api.post(`/api/models/${draft}/unpublish`, { data: { version } }), 'unpublish the draft model');
  return created.id;
}

/** The seeded group: alice's, with bart (known to the API once he has made a request, R61). */
async function createSeedGroup(api: APIRequestContext): Promise<string> {
  const bart = await apiAs('bart');
  try {
    await signInViaApi(bart);
  } finally {
    await bart.dispose();
  }
  return (await seedGroup(api, groupSeeder.name, [await studentId(api, 'bart')])).id;
}

/** The seeded quiz: published, linked to the seeded chapter, one single-choice question (lib/seed-quiz.ts). */
async function createSeedQuiz(api: APIRequestContext): Promise<string> {
  const chapterId = readSeed().chapter;
  if (!chapterId) throw new Error('seed quiz: no seeded chapter (the chapter kind is seeded first)');
  const created = await ok<{ id: string; version: number }>(
    await api.post('/api/quizzes', { data: quizInput({ name: SEED_QUIZ_NAME, chapterId }) }),
    'create seed quiz',
  );
  await ok(
    await api.post(`/api/quizzes/${created.id}/publish`, { data: { version: created.version } }),
    'publish quiz',
  );
  return created.id;
}

/** Page size of a lookup by name (the API's largest, common.yaml `Size`) and how many pages it may read. */
export const FIND_PAGE_SIZE = 100;
export const FIND_MAX_PAGES = 20;

/**
 * The id of the item named exactly `name` in a listing, or null (as scripts/seed does for its idempotent re-run). The
 * `name` filter matches a substring, so on a polluted stack the exact name can sit past the first page: pages are read
 * until it or the end (DEVCR-M3-3 NIT-5), at most FIND_MAX_PAGES, then it fails instead of creating a duplicate.
 */
export async function findByName(
  api: APIRequestContext,
  listing: Seeder['listing'],
  name: string,
): Promise<string | null> {
  for (let page = 0; page < FIND_MAX_PAGES; page++) {
    const found = await ok<{ total: number; elements: { id: string; name: string }[] }>(
      await api.get(`${listing}?name=${encodeURIComponent(name)}&size=${FIND_PAGE_SIZE}&page=${page}`),
      `find ${name}`,
    );
    const hit = found.elements.find((item) => item.name === name);
    if (hit) return hit.id;
    if ((page + 1) * FIND_PAGE_SIZE >= found.total || found.elements.length === 0) return null;
  }
  throw new Error(`find ${name}: more than ${FIND_MAX_PAGES * FIND_PAGE_SIZE} items match in ${listing}`);
}

/**
 * One kind: the recorded id when it still answers, else the item found by its name (the record file was lost while the
 * stack stayed: creating again would give a second seed with the same name and a strict-mode failure in the specs),
 * else a new one.
 */
export async function ensureSeed(
  seeder: Seeder,
  api: APIRequestContext,
  known: string | undefined,
): Promise<{ id: string; reused: boolean }> {
  if (known && (await seeder.exists(api, known))) return { id: known, reused: true };
  const found = await findByName(api, seeder.listing, seeder.name);
  if (found && (await seeder.exists(api, found))) return { id: found, reused: true };
  return { id: await seeder.create(api), reused: false };
}

/** Seeds every kind in order; returns what was created or reused. */
export async function seedStack(): Promise<Record<string, { id: string; reused: boolean }>> {
  const done: Record<string, { id: string; reused: boolean }> = {};
  for (const kind of seedKinds) {
    const seeder = seeders[kind];
    const api = await apiAs(seeder.user);
    try {
      const result = await ensureSeed(seeder, api, readSeed()[kind]);
      if (result.id !== readSeed()[kind]) writeSeed(kind, result.id);
      done[kind] = result;
    } finally {
      await api.dispose();
    }
  }
  // The uploads above share the gateway's upload zone with the Moodle import, whose burst is the smallest: the first
  // import of the suite would be answered 429 (lib/upload-zone.ts). Wait, once, until the zone accepts it again.
  const waited = await settleUploadZone();
  if (waited > 0) console.info(`[e2e][seed] waited ${(waited / 1000).toFixed(1)} s for the gateway upload zone`);
  return done;
}
