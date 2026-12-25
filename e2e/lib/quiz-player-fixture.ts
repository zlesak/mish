// Quizzes for the player's e2e (M3-9) created through the API as alice: one question of each of the six types over
// the seeded model (lib/seed.ts, published, with the areas texture of fixtures/models), or the same without the texture
// question. The canary KANAREK-1 is in every key field that holds text (accepted answers) and is the quiz description's
// twin only by name, so a test can prove no key reaches the student before R47 allows it (S1). Low-entropy values only.
// `seed:quiz` arrives with M3-7 stage 2; until then each test makes its own quiz (unique name per call).
import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { AREAS } from './models';
import { readSeed } from './seed';
import { catalogText } from './texts';
import { areaIdIn, type TextureWithAreas } from './areas';

/** The marker that stands for the answer key; it must never reach a student's response before R47 allows it. */
export const CANARY = 'KANAREK-1';

/** Area colours of fixtures/models/koule-oblasti.csv, by the names in AREAS (the correct one: Severní pól). */
export const AREA_COLORS = { 'Severní pól': '#ff0000', Rovník: '#00ff00', 'Jižní pól': '#0000ff' } as const;
export const CORRECT_AREA = AREAS[0];

export interface QuizFixture {
  id: string;
  name: string;
  version: number;
  modelId: string | null;
}

const item = (itemId: string, text: string) => ({ itemId, text });

interface ModelDetail {
  otherTextures?: TextureWithAreas[];
}

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as T;
}

/** The seeded model, the id (`Texture.id`) of its areas texture (the one with the CSV) and the correct area's id. */
async function seededAreasTexture(api: APIRequestContext): Promise<TextureRef> {
  const modelId = readSeed().model;
  if (!modelId) throw new Error('no seeded model: run the warm-up project first (lib/seed.ts)');
  const model = await ok<ModelDetail>(await api.get(`/api/models/${modelId}`), 'seeded model');
  const texture = model.otherTextures?.find((t) => t.name === 'Oblasti') ?? model.otherTextures?.[0];
  if (!texture?.id) throw new Error('the seeded model has no areas texture');
  return { modelId, textureId: texture.id, areaId: areaIdIn(texture, AREA_COLORS[CORRECT_AREA]) };
}

interface TextureRef {
  modelId: string;
  textureId: string;
  /** The stable id of the correct area (ADR 0009 R88). */
  areaId: string;
}

/** The questions in the author's order (the ordering key = this order, the matching key = these pairs). */
function questionsFor(texture: TextureRef | null, secondTexture: boolean) {
  const questions: Record<string, unknown>[] = [
    {
      type: 'SINGLE_CHOICE',
      questionText: 'Která kost je nejdelší v lidském těle?',
      points: 2,
      options: [item('a', 'Stehenní kost'), item('b', 'Loketní kost')],
      key: { type: 'SINGLE_CHOICE', correctItemId: 'a' },
    },
    {
      type: 'MULTIPLE_CHOICE',
      questionText: 'Které kosti jsou v dolní končetině?',
      points: 1,
      options: [item('a', 'Stehenní kost'), item('b', 'Loketní kost'), item('c', 'Lýtková kost')],
      key: { type: 'MULTIPLE_CHOICE', correctItemIds: ['a', 'c'] },
    },
    {
      type: 'OPEN_TEXT',
      questionText: 'Napište heslo kanárku.',
      points: 1,
      key: { type: 'OPEN_TEXT', acceptableAnswers: [CANARY], exactMatch: false },
    },
    {
      type: 'MATCHING',
      questionText: 'Přiřaďte k části kosti sval.',
      points: 3,
      leftItems: [item('l1', 'Velký chocholík'), item('l2', 'Malý chocholík')],
      rightItems: [item('r1', 'Střední hýžďový sval'), item('r2', 'Bedrokyčlostehenní sval')],
      key: { type: 'MATCHING', correctMatches: { l1: 'r1', l2: 'r2' } },
    },
    {
      type: 'ORDERING',
      questionText: 'Seřaďte části stehenní kosti od hlavy.',
      points: 3,
      items: [item('o1', 'Hlavice'), item('o2', 'Krček'), item('o3', 'Tělo')],
      key: { type: 'ORDERING', correctOrder: ['o1', 'o2', 'o3'] },
    },
  ];
  if (texture)
    questions.push({
      type: 'TEXTURE_CLICK',
      questionText: 'Označte na modelu severní pól.',
      points: 3,
      modelId: texture.modelId,
      textureId: texture.textureId,
      key: { type: 'TEXTURE_CLICK', areaId: texture.areaId },
    });
  // A second question on the same model and texture: the player keeps one scene from the first to it.
  if (texture && secondTexture) questions.push({ ...questions.at(-1), questionText: 'Označte severní pól znovu.' });
  return questions;
}

/**
 * A published quiz of alice: six question types (with `texture: true`, the texture question last; `secondTexture` adds
 * one more on the same model) or five. `timeLimit`
 * in minutes (0 = none); `showCorrectAnswers` false by default (R47).
 */
export async function createQuizViaApi(
  api: APIRequestContext,
  {
    texture = true,
    timeLimit = 20,
    showCorrectAnswers = false,
    publish = true,
    secondTexture = false,
  }: {
    texture?: boolean;
    timeLimit?: number;
    showCorrectAnswers?: boolean;
    publish?: boolean;
    secondTexture?: boolean;
  } = {},
): Promise<QuizFixture> {
  const textureRef = texture ? await seededAreasTexture(api) : null;
  const name = `Kvíz přehrávače ${randomUUID().slice(0, 8)}`;
  const created = await ok<{ id: string; version: number }>(
    await api.post('/api/quizzes', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: {
        name,
        description: 'Kvíz pro e2e přehrávače (M3-9).',
        chapterId: null,
        timeLimit,
        maxAttempts: null,
        showCorrectAnswers,
        questions: questionsFor(textureRef, secondTexture),
      },
    }),
    `create quiz ${name}`,
  );
  let { version } = created;
  if (publish) {
    const published = await ok<{ version: number }>(
      await api.post(`/api/quizzes/${created.id}/publish`, { data: { version } }),
      `publish quiz ${created.id}`,
    );
    version = published.version;
  }
  return { id: created.id, name, version, modelId: textureRef?.modelId ?? null };
}

/** Turns "Po odeslání ukázat studentům správné odpovědi" on (R47) for a quiz of alice. */
export async function showCorrectAnswersViaApi(api: APIRequestContext, quiz: QuizFixture): Promise<void> {
  const full = await ok<Record<string, unknown> & { version: number }>(
    await api.get(`/api/quizzes/${quiz.id}/with-answers`),
    `quiz ${quiz.id} with answers`,
  );
  const body = {
    name: full['name'],
    description: full['description'],
    chapterId: full['chapterId'] ?? null,
    timeLimit: full['timeLimit'],
    maxAttempts: full['maxAttempts'] ?? null,
    showCorrectAnswers: true,
    questions: full['questions'],
    version: full.version,
  };
  await ok(await api.put(`/api/quizzes/${quiz.id}`, { data: body }), `update quiz ${quiz.id}`);
}

/** The attempt page of a quiz. */
export const attemptPath = (quiz: QuizFixture) => `/quizzes/${quiz.id}/attempt`;

/**
 * "Spustit kvíz" on the attempt page opened by its address: with no running attempt the page only says what a start
 * means, and starts on the press. Returns once the first question is on screen: the start screen has the same h1.
 */
export async function pressStart(page: Page): Promise<void> {
  await page.getByRole('button', { name: catalogText('quizzes:detail.start.button') }).click();
  await expect(page.locator('#quiz-step')).toBeVisible();
}

/** The question card (its fieldset) whose text is `text`. */
export const questionCard = (page: Page, text: string) => page.getByRole('group', { name: new RegExp(escape(text)) });

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Waits until the save state of the question on screen says "Uloženo" (the server confirmed it). */
export async function expectSaved(page: Page, card = page.locator('fieldset')): Promise<void> {
  await expect(card.getByText('Uloženo', { exact: true })).toBeVisible();
}

/** A record of the offline queue (R65) as the page keeps it in IndexedDB: its key and the questions it holds. */
export interface LocalQueueRecord {
  key: string;
  questionIds: string[];
}

/**
 * The offline queue of the page's origin (`mish-attempts`, apps/quizzes/src/player/localQueue.ts), read in the page.
 * A missing database is an empty queue; the check never creates it.
 */
export async function localQueue(page: Page): Promise<LocalQueueRecord[]> {
  return page.evaluate(async () => {
    const names = (await indexedDB.databases()).map((d) => d.name);
    if (!names.includes('mish-attempts')) return [];
    const db = await new Promise<IDBDatabase | null>((resolve) => {
      const req = indexedDB.open('mish-attempts');
      // Gone since databases() (a sign-out): never create an empty one the app could not upgrade (DEVCR NIT-7).
      req.onupgradeneeded = () => req.transaction?.abort();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
    if (db === null) return [];
    try {
      if (!db.objectStoreNames.contains('queue')) return [];
      const records = await new Promise<{ key: string; entries: Record<string, unknown> }[]>((resolve, reject) => {
        const req = db.transaction('queue').objectStore('queue').getAll();
        req.onsuccess = () => resolve(req.result as { key: string; entries: Record<string, unknown> }[]);
        req.onerror = () => reject(req.error ?? new Error('read failed'));
      });
      return records.map((r) => ({ key: r.key, questionIds: Object.keys(r.entries) }));
    } finally {
      db.close();
    }
  });
}

/** Whether the offline queue's database exists at all (signOut deletes it, S9). */
export const hasLocalQueueDatabase = (page: Page): Promise<boolean> =>
  page.evaluate(async () => (await indexedDB.databases()).some((d) => d.name === 'mish-attempts'));
