// Courses on the e2e stack (PV-4, #228; ADR 0009 R85, R86): the `seed:course` fixture the route sweep opens and the
// API steps of features/kurzy.feature. The fixture is alice's published course „Ukázkový kurz (e2e)“ with the seeded
// chapter (published, granted to all signed-in users), so every persona's sweep reaches the course page and the
// teacher's the editor. Plain API calls, no Playwright UI.
import type { APIRequestContext } from '@playwright/test';
import { createChapterViaApi, deleteChapterViaApi } from './api';
import { grantOnlyToGroup, seedGroup } from './groups';
import { readSeed } from './seed';

export const SEED_COURSE_NAME = 'Ukázkový kurz (e2e)';

interface Course {
  id: string;
  name: string;
  state: 'draft' | 'published';
  version: number;
  chapterIds: string[];
}

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (response.status() === 204 ? undefined : await response.json()) as T;
}

/** A published course of the caller (`api` = a teacher) with the chapters in this order (createCourse makes a draft). */
export async function createPublishedCourse(
  api: APIRequestContext,
  name: string,
  chapterIds: readonly string[],
): Promise<Course> {
  const draft = await ok<Course>(
    await api.post('/api/courses', { data: { name, chapterIds: [...chapterIds] } }),
    `create course ${name}`,
  );
  return ok<Course>(
    await api.put(`/api/courses/${draft.id}`, {
      data: { name, chapterIds: [...chapterIds], state: 'published', version: draft.version },
    }),
    `publish course ${name}`,
  );
}

/** Deletes a course of the test's own; one already gone is fine. */
export async function deleteCourseViaApi(api: APIRequestContext, id: string): Promise<void> {
  const response = await api.delete(`/api/courses/${encodeURIComponent(id)}`);
  if (response.status() !== 204 && response.status() !== 404)
    throw new Error(`delete course ${id}: ${response.status()}`);
}

/**
 * The `seed:course` seeder (shape of lib/seeding.ts `Seeder`, registered there): alice's published course with the
 * seeded chapter. Seeded after `chapter`.
 */
export const courseSeeder = {
  user: 'alice' as const,
  listing: '/api/courses' as const,
  name: SEED_COURSE_NAME,
  exists: async (api: APIRequestContext, id: string): Promise<boolean> => {
    const response = await api.get(`/api/courses/${encodeURIComponent(id)}`);
    if (!response.ok()) return false;
    const course = (await response.json()) as Course;
    // Still published and still holding the seeded chapter: else a student's sweep would meet the 404 page.
    return course.name === SEED_COURSE_NAME && course.state === 'published' && course.chapterIds.length > 0;
  },
  create: async (api: APIRequestContext): Promise<string> => {
    const chapterId = readSeed().chapter;
    if (!chapterId) throw new Error('seed course: no seeded chapter (the chapter kind is seeded first)');
    return (await createPublishedCourse(api, SEED_COURSE_NAME, [chapterId])).id;
  },
};

/** What one scenario of kurzy.feature made (all alice's), for its steps and its clean-up. */
export interface CourseScenario {
  course: { id: string; name: string };
  /** The course's chapters in course order, with their names. */
  chapters: { id: string; name: string; version: number }[];
  groupId?: string;
}

async function publishedChapter(api: APIRequestContext, name: string, modelId: string) {
  const created = await createChapterViaApi(api, { name, modelId });
  const published = await ok<{ version: number }>(
    await api.post(`/api/chapters/${created.id}/publish`, { data: { version: created.version } }),
    `publish chapter ${name}`,
  );
  return { id: created.id, name, version: published.version };
}

/**
 * NAV-009, CRS-006: alice's published course of three chapters; the first and the third are granted to all signed-in
 * users (publishing does that), the middle one only to an empty group of alice's, so no student may read it. bart's
 * "Další kapitola" from the first must skip it. The name starts with "0" so the course comes first by name in "Moje
 * kurzy" (the block shows five) on a stack that has more.
 */
export async function courseWithHiddenMiddle(api: APIRequestContext, run: string): Promise<CourseScenario> {
  const modelId = readSeed().model;
  if (!modelId) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  const chapters = [];
  for (const label of ['Mozeček', 'Mozkový kmen', 'Koncový mozek'])
    chapters.push(await publishedChapter(api, `${label} ${run} (e2e)`, modelId));
  const group = await seedGroup(api, `Prázdná skupina ${run} (e2e)`);
  await grantOnlyToGroup(api, chapters[1]!.id, group.id);
  const name = `0 Kurz ${run} (e2e)`;
  const course = await createPublishedCourse(
    api,
    name,
    chapters.map((c) => c.id),
  );
  return { course: { id: course.id, name }, chapters, groupId: group.id };
}

/**
 * CRS-006, CRS-030: alice's published course whose only chapter is granted just to the seeded group (alice's, with
 * bart; `seed:group`). bart sees the course, erik (in no group) does not: not in his "Moje kurzy", the page is a 404.
 */
export async function courseForSeededGroup(api: APIRequestContext, run: string): Promise<CourseScenario> {
  const { model: modelId, group: groupId } = readSeed();
  if (!modelId || !groupId) throw new Error('no seeded model or group: run the warm-up project first (lib/seed.ts)');
  const chapter = await publishedChapter(api, `Hypotalamus ${run} (e2e)`, modelId);
  await grantOnlyToGroup(api, chapter.id, groupId);
  const name = `0 Kurz skupiny ${run} (e2e)`;
  const course = await createPublishedCourse(api, name, [chapter.id]);
  return { course: { id: course.id, name }, chapters: [chapter] };
}

/** Removes what a scenario made: the course, its chapters (at their current version) and the group. */
export async function cleanUpCourseScenario(api: APIRequestContext, scenario: CourseScenario): Promise<void> {
  await deleteCourseViaApi(api, scenario.course.id).catch(() => undefined);
  for (const chapter of scenario.chapters) {
    const current = await api.get(`/api/chapters/${chapter.id}`);
    if (!current.ok()) continue;
    const { version } = (await current.json()) as { version: number };
    await deleteChapterViaApi(api, { id: chapter.id, version }).catch(() => undefined);
  }
  if (scenario.groupId) await api.delete(`/api/groups/${scenario.groupId}`).catch(() => undefined);
}
