// `seed:analytics` (AN-10): data above the analytics thresholds for the exit of the analytics phase
// (features/exit-an.feature, docs/history/an-exit.md). The test realm has only two students (bart, erik), but chapter
// reach needs ≥ 5 learners (AN-026), the discrimination of a question ≥ 10 first attempts (AN-020) and "study and result"
// ≥ 5 in both groups (AN-029). So synthetic test-realm students (`k6-student-001`.., perf/k6/create-users.sh, the same
// users the load test signs in) produce the records and results through the real API, the way a class would: reading
// progress (T1 records), the browser collector's batches (T2) and quiz attempts. Nothing is written into the database
// directly: every record passes the producers, the pseudonym and the ingest checks of the deployed release.
//
// What it builds, as alice (names end with "(analytika e2e)"; idempotent: a complete seed is found by name and reused):
// - a published chapter over the seeded model with three subchapters;
// - a quiz of that chapter (2 minutes, correct answers NOT shown, R47): one choice, one open answer, one texture area;
// - READERS (6) read the whole chapter (T1 completed + T2 dwell) and answer everything right;
// - OTHERS (6) only open the chapter and answer wrong ("tibie" each time, so the repeated wrong text shows, AN-022) and
//   pick another area (the confusion matrix has two rows, AN-023);
// - LATE (2) start the quiz, answer nothing and let the close job end the attempt (`expired`: "došel čas", AN-021).
// 14 first attempts: discrimination shown; reach shown (12 learners, 6 did / 6 did not read each subchapter); study and
// result shown (6 readers vs 8 others).
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { request as playwrightRequest, type APIRequestContext } from '@playwright/test';
import { apiAs, stackUrl } from './api';
import { readSeed, writeSeed } from './seed';
import { areaIdIn, type TextureWithAreas } from './areas';

export const ANALYTICS_SEED = {
  chapter: 'Kapitola analytiky (analytika e2e)',
  quiz: 'Kvíz analytiky (analytika e2e)',
  subchapters: ['Kosti dolní končetiny', 'Kosti horní končetiny', 'Lebka'] as const,
  subchapterIds: ['an1', 'an2', 'an3'] as const,
  questions: {
    choice: 'Která kost je nejdelší v lidském těle? (analytika)',
    open: 'Jak se latinsky jmenuje stehenní kost? (analytika)',
    texture: 'Označte na modelu severní pól. (analytika)',
  },
  /** The repeated wrong open answer of OTHERS (and of bart in the exit). */
  wrongText: 'tibie',
  rightText: 'femur',
} as const;

/** Synthetic students: k6-student-001..014 of the test realm (perf/k6/users.ts names, password of K6_PASSWORD). */
export const synthetic = (i: number) => `k6-student-${String(i + 1).padStart(3, '0')}`;
export const READERS = [0, 1, 2, 3, 4, 5].map(synthetic);
export const OTHERS = [6, 7, 8, 9, 10, 11].map(synthetic);
export const LATE = [12, 13].map(synthetic);
/** First attempts the complete seed holds (AN-020 needs 10). */
export const SEED_RESULTS = READERS.length + OTHERS.length + LATE.length;
const QUIZ_MINUTES = 2;

/** Seed area colours (fixtures/models/koule-oblasti.csv, lib/quiz-player-fixture.ts AREA_COLORS). */
const RIGHT_AREA = '#ff0000';
const WRONG_AREA = '#00ff00';
const RIGHT_CHOICE = 'Stehenní kost';
const WRONG_CHOICE = 'Holenní kost';

async function ok<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (response.status() === 204 || response.status() === 202 ? undefined : await response.json()) as T;
}

/** A request context of a synthetic student (password grant of the test client, as perf/k6/lib/client.js). */
export async function apiAsSynthetic(username: string): Promise<APIRequestContext> {
  const baseURL = stackUrl();
  const anonymous = await playwrightRequest.newContext({ baseURL, ignoreHTTPSErrors: true });
  try {
    const response = await anonymous.post('/auth/realms/mish/protocol/openid-connect/token', {
      form: {
        grant_type: 'password',
        client_id: 'mish-e2e',
        username,
        password: process.env['K6_PASSWORD'] ?? 'password',
      },
    });
    if (!response.ok())
      throw new Error(
        `seed:analytics needs the synthetic students of the test realm (${username}: ${response.status()}): ` +
          'run perf/k6/create-users.sh <keycloak container> first (docs/history/an-exit.md)',
      );
    const { access_token: token } = (await response.json()) as { access_token: string };
    return playwrightRequest.newContext({
      baseURL,
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: { Authorization: `Bearer ${token}` },
    });
  } finally {
    await anonymous.dispose();
  }
}

async function seededAreasTexture(
  alice: APIRequestContext,
): Promise<{ modelId: string; textureId: string; areaId: string }> {
  const modelId = readSeed().model;
  if (!modelId) throw new Error('seed:analytics: no seeded model (the warm-up seeds it first)');
  const model = await ok<{ otherTextures?: TextureWithAreas[] }>(
    await alice.get(`/api/models/${modelId}`),
    'seeded model',
  );
  const texture = model.otherTextures?.find((t) => t.name === 'Oblasti') ?? model.otherTextures?.[0];
  if (!texture?.id) throw new Error('seed:analytics: the seeded model has no areas texture');
  // ADR 0009 R88: the key names the area by its stable id.
  return { modelId, textureId: texture.id, areaId: areaIdIn(texture, RIGHT_AREA) };
}

function quizInput(chapterId: string, texture: { modelId: string; textureId: string; areaId: string }) {
  const q = ANALYTICS_SEED.questions;
  return {
    name: ANALYTICS_SEED.quiz,
    description: 'Kvíz se syntetickými výsledky pro exit analytiky.',
    chapterId,
    timeLimit: QUIZ_MINUTES,
    maxAttempts: null,
    showCorrectAnswers: false,
    questions: [
      {
        type: 'SINGLE_CHOICE',
        questionText: q.choice,
        points: 1,
        options: [
          { itemId: 'a', text: RIGHT_CHOICE },
          { itemId: 'b', text: WRONG_CHOICE },
        ],
        key: { type: 'SINGLE_CHOICE', correctItemId: 'a' },
      },
      {
        type: 'OPEN_TEXT',
        questionText: q.open,
        points: 1,
        key: { type: 'OPEN_TEXT', acceptableAnswers: [ANALYTICS_SEED.rightText], exactMatch: false },
      },
      {
        type: 'TEXTURE_CLICK',
        questionText: q.texture,
        points: 1,
        modelId: texture.modelId,
        textureId: texture.textureId,
        key: { type: 'TEXTURE_CLICK', areaId: texture.areaId },
      },
    ],
  };
}

export interface AnalyticsSeed {
  chapterId: string;
  quizId: string;
}

interface Attempt {
  attemptId: string;
  questions: {
    questionId: string;
    type: string;
    options?: { itemId: string; text: string }[];
    letters?: { letter: string; color: string }[];
  }[];
}

/** One synthetic student's whole part, in the order a student would do it. */
async function play(
  student: APIRequestContext,
  role: 'reader' | 'other' | 'late',
  seed: AnalyticsSeed & { modelId: string },
  release: string,
): Promise<void> {
  const progress = (subchapterId: string, read: boolean) =>
    student.put(`/api/chapters/${seed.chapterId}/reading-progress`, { data: { subchapterId, read } });
  if (role !== 'late') {
    // Opening the chapter (AN-010): the first progress write; readers mark each subchapter read (AN-011).
    await ok(await progress(ANALYTICS_SEED.subchapterIds[0], role === 'reader'), 'reading progress');
    if (role === 'reader') {
      for (const id of ANALYTICS_SEED.subchapterIds.slice(1)) await ok(await progress(id, true), 'reading progress');
      // The browser collector's batch (T2): reading time of each subchapter and one view of the model.
      await ok(
        await student.post('/api/learning-events', {
          data: {
            release,
            events: [
              ...ANALYTICS_SEED.subchapterIds.map((subchapterId, i) => ({
                kind: 'subchapter-dwell',
                chapterId: seed.chapterId,
                subchapterId,
                durationMs: 40_000 + i * 15_000,
              })),
              { kind: 'model-view', modelId: seed.modelId, durationMs: 20_000, rot: 4, zoom: 1, tex: 0 },
            ],
          },
        }),
        'learning events',
      );
    }
  }
  const attempt = await ok<Attempt>(
    await student.post('/api/attempts', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { quizId: seed.quizId },
    }),
    'start attempt',
  );
  if (role === 'late') return; // left to the close job: expired with nothing answered
  const right = role === 'reader';
  const answers = attempt.questions.map((q) => {
    if (q.type === 'SINGLE_CHOICE') {
      // the server gives the options its own ids, so pick by text
      const itemId = q.options?.find((o) => o.text === (right ? RIGHT_CHOICE : WRONG_CHOICE))?.itemId;
      if (!itemId) throw new Error('seed:analytics: the choice question lost its options');
      return { questionId: q.questionId, answer: { type: 'SINGLE_CHOICE', itemId } };
    }
    if (q.type === 'OPEN_TEXT')
      return {
        questionId: q.questionId,
        answer: { type: 'OPEN_TEXT', text: right ? ANALYTICS_SEED.rightText : ANALYTICS_SEED.wrongText },
      };
    const color = right ? RIGHT_AREA : WRONG_AREA;
    const letter = q.letters?.find((l) => l.color.toLowerCase() === color)?.letter;
    if (!letter) throw new Error(`seed:analytics: no area ${color} among the letters of the texture question`);
    return { questionId: q.questionId, answer: { type: 'TEXTURE_CLICK', letter } };
  });
  await ok(
    await student.post(`/api/attempts/${attempt.attemptId}/submit`, {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { answers },
    }),
    'submit attempt',
  );
}

/** Results of the quiz as its owner sees them (the owner projection is eventual, R49). */
async function resultCount(alice: APIRequestContext, quizId: string): Promise<{ total: number; expired: number }> {
  const page = await ok<{ total: number; elements: { completion: string }[] }>(
    await alice.get(`/api/results?quizId=${quizId}&size=100`),
    'results of the analytics quiz',
  );
  return { total: page.total, expired: page.elements.filter((r) => r.completion === 'expired').length };
}

async function findByExactName(alice: APIRequestContext, listing: string, name: string): Promise<string | null> {
  const page = await ok<{ elements: { id: string; name: string }[] }>(
    await alice.get(`/api/${listing}?name=${encodeURIComponent(name)}&size=100`),
    `find ${name}`,
  );
  return page.elements.find((e) => e.name === name)?.id ?? null;
}

async function removeIncomplete(alice: APIRequestContext): Promise<void> {
  // every leftover of broken runs, not only the first one found (bounded, a delete that fails stops it)
  for (let i = 0; i < 10; i++) {
    const quizId = await findByExactName(alice, 'quizzes', ANALYTICS_SEED.quiz);
    if (!quizId) break;
    const { version } = await ok<{ version: number }>(await alice.get(`/api/quizzes/${quizId}/summary`), 'quiz');
    await ok(await alice.delete(`/api/quizzes/${quizId}?version=${version}`), 'delete incomplete quiz');
  }
  for (let i = 0; i < 10; i++) {
    const chapterId = await findByExactName(alice, 'chapters', ANALYTICS_SEED.chapter);
    if (!chapterId) break;
    const { version } = await ok<{ version: number }>(await alice.get(`/api/chapters/${chapterId}`), 'chapter');
    await ok(await alice.delete(`/api/chapters/${chapterId}?version=${version}`), 'delete incomplete chapter');
  }
}

/**
 * Ensures `seed:analytics` (see the file header) and returns its ids. A complete seed (the quiz has at least
 * SEED_RESULTS results, LATE ones expired) is reused; an incomplete one (a run that broke off) is deleted and made again.
 * The first run waits for the close job (the quiz limit + 15 s, R44): about 2.5 minutes.
 */
export async function ensureAnalyticsSeed(): Promise<AnalyticsSeed> {
  return withSeedLock(seedOnce);
}

const LOCK_DIR = path.resolve(import.meta.dirname, '../.auth/seed-analytics.lock');
const LOCK_STALE_MS = 15 * 60_000;

/**
 * Scenarios run in parallel workers and each asks for the seed: one worker builds it while the others wait, then they
 * find it complete. A lock directory (mkdir is atomic) left by a killed run is taken over after LOCK_STALE_MS. `seed:pv1`
 * (lib/seed-pv1.ts) uses the same lock with its own directory.
 */
export async function withSeedLock<T>(work: () => Promise<T>, lockDir = LOCK_DIR): Promise<T> {
  mkdirSync(path.dirname(lockDir), { recursive: true });
  for (;;) {
    try {
      mkdirSync(lockDir);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (Date.now() - (statSync(lockDir, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > LOCK_STALE_MS)
        rmSync(lockDir, { recursive: true, force: true });
      else await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
  try {
    return await work();
  } finally {
    rmSync(lockDir, { recursive: true, force: true });
  }
}

async function seedOnce(): Promise<AnalyticsSeed> {
  const alice = await apiAs('alice');
  try {
    const known = await findByExactName(alice, 'quizzes', ANALYTICS_SEED.quiz);
    if (known) {
      const counts = await resultCount(alice, known);
      if (counts.total >= SEED_RESULTS && counts.expired >= LATE.length) {
        const { chapterId } = await ok<{ chapterId: string }>(await alice.get(`/api/quizzes/${known}/summary`), 'quiz');
        writeSeed('analytics', known);
        return { chapterId, quizId: known };
      }
    }
    await removeIncomplete(alice);

    const texture = await seededAreasTexture(alice);
    const blocks = ANALYTICS_SEED.subchapters.flatMap((title, i) => [
      { id: ANALYTICS_SEED.subchapterIds[i], type: 'header', data: { text: title, level: 1 } },
      { id: `an-odstavec${i + 1}`, type: 'paragraph', data: { text: `Text podkapitoly ${i + 1} pro exit analytiky.` } },
    ]);
    const chapter = await ok<{ id: string; version: number }>(
      await alice.post('/api/chapters', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: { name: ANALYTICS_SEED.chapter, content: { blocks }, mainModelId: texture.modelId },
      }),
      'create analytics chapter',
    );
    await ok(
      await alice.post(`/api/chapters/${chapter.id}/publish`, {
        data: { version: chapter.version, access: { audience: 'all-authenticated' } },
      }),
      'publish analytics chapter',
    );
    const quiz = await ok<{ id: string; version: number }>(
      await alice.post('/api/quizzes', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: quizInput(chapter.id, texture),
      }),
      'create analytics quiz',
    );
    await ok(await alice.post(`/api/quizzes/${quiz.id}/publish`, { data: { version: quiz.version } }), 'publish quiz');
    const seed = { chapterId: chapter.id, quizId: quiz.id, modelId: texture.modelId };

    const release = ((await (await alice.get('/release.json')).json()) as { version: string }).version;
    const roles = [
      ...READERS.map((u) => [u, 'reader'] as const),
      ...OTHERS.map((u) => [u, 'other'] as const),
      ...LATE.map((u) => [u, 'late'] as const),
    ];
    for (const [username, role] of roles) {
      const student = await apiAsSynthetic(username);
      try {
        await play(student, role, seed, release);
      } finally {
        await student.dispose();
      }
    }
    // Ready when the owner sees every result, the expired ones included (close job: deadline + 15 s, R44).
    const until = Date.now() + (QUIZ_MINUTES * 60 + 120) * 1000;
    for (;;) {
      const counts = await resultCount(alice, quiz.id);
      if (counts.total >= SEED_RESULTS && counts.expired >= LATE.length) break;
      if (Date.now() > until)
        throw new Error(`seed:analytics: ${counts.total}/${SEED_RESULTS} results (${counts.expired} expired) in time`);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    writeSeed('analytics', quiz.id);
    return { chapterId: chapter.id, quizId: quiz.id };
  } finally {
    await alice.dispose();
  }
}

/**
 * PV-9 (#326, heatmapa.feature): `area-select` clicks of synthetic students (the k6 students of the test realm, as above)
 * on one areas texture of a published model in the model detail, through the real ingest (`POST /api/learning-events`,
 * T2): one click per student and group at the group's UV. The heatmap shows a cell only from 5 different students
 * (AN-067), and the realm has only two real students. `from` = the first synthetic student's index (0-based).
 */
export async function seedAreaSelections(
  seed: { modelId: string; textureId: string },
  groups: readonly { uv: readonly [number, number]; students: number; from: number }[],
): Promise<void> {
  const alice = await apiAs('alice');
  let release: string;
  try {
    release = ((await (await alice.get('/release.json')).json()) as { version: string }).version;
  } finally {
    await alice.dispose();
  }
  for (const group of groups)
    for (let i = 0; i < group.students; i++) {
      const student = await apiAsSynthetic(synthetic(group.from + i));
      try {
        // 202 without a body: whether the click was stored shows only in the heatmap (the step reads it back).
        await ok(
          await student.post('/api/learning-events', {
            data: {
              release,
              events: [
                {
                  kind: 'area-select',
                  modelId: seed.modelId,
                  textureId: seed.textureId,
                  uv: group.uv,
                  context: 'model',
                },
              ],
            },
          }),
          'area selection',
        );
      } finally {
        await student.dispose();
      }
    }
}
