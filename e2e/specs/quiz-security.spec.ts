// Answer-key protections on a deployed stack (M3-12, PLAN-M3 §4, Done list of M3-12). API-level, as each persona, so a
// regression in the deployed image fails here whatever the UI does:
// - S1: no response bart can reach (start, state, read, save, submit, result, listings, summary) carries the canary
//   KANAREK-1 or the NAME of a key field (`correctOrder`, `areaColor`, …) while R47 does not allow it; bart never
//   gets the questions outside an attempt (getQuiz 403, with-answers 403);
// - S2 (Done-list mutant "kvíz bez míchání"): 8 ordering items and 8 right items of a matching question never come
//   to the student in the author's order (1/8! = 1/40 320 per list by chance; a server that does not shuffle fails
//   every time);
// - S6: another student's result is 403 for bart (and the result page says it could not load it); another
//   teacher (dana) does not read it either; the admin does (R49).
// CH-011 (the Done-list mutant "kapitola s quizzes") is specs/chapters-reader.spec.ts on a chapter that has a quiz.
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs } from '../lib/api';
import { AREA_COLORS, CANARY, CORRECT_AREA } from '../lib/quiz-player-fixture';
import { readSeed } from '../lib/seed';
import { texts } from '../lib/release';
import { useSession } from '../lib/session';
import { areaIdIn, type TextureWithAreas } from '../lib/areas';

/** Names of the key's fields (quiz-core `AnswerKey`, quiz.yaml `QuizWithAnswers`): none may reach a student (S1). */
const KEY_FIELDS = [
  'correctItemId',
  'correctItemIds',
  'correctOrder',
  'correctMatches',
  'acceptableAnswers',
  'exactMatch',
  'areaColor',
  'areaId',
  'correctAnswer',
  '"key"',
  'keySnapshot',
];

const EIGHT = ['Atlas', 'Čepovec', 'Obratel C3', 'Obratel C4', 'Obratel C5', 'Obratel C6', 'Vyniklý obratel', 'Th1'];
const item = (prefix: string, text: string, i: number) => ({ itemId: `${prefix}${i}`, text });

async function json<T>(response: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`);
  return (await response.json()) as T;
}

interface Created {
  id: string;
  name: string;
}

/** The seeded model and the id of its areas texture (the texture question needs a published model with a CSV). */
async function seededTexture(
  alice: APIRequestContext,
): Promise<{ modelId: string; textureId: string; areaId: string }> {
  const modelId = readSeed().model;
  if (!modelId) throw new Error('no seeded model: run the warm-up project first');
  const model = await json<{ otherTextures?: TextureWithAreas[] }>(
    await alice.get(`/api/models/${modelId}`),
    'seeded model',
  );
  const texture = model.otherTextures?.find((t) => t.name === 'Oblasti') ?? model.otherTextures?.[0];
  if (!texture?.id) throw new Error('the seeded model has no areas texture');
  return { modelId, textureId: texture.id, areaId: areaIdIn(texture, AREA_COLORS[CORRECT_AREA]) };
}

/**
 * A published quiz of alice with all six question types (DEVCR-M3-12 NIT-2: every key field name meets a question that
 * has it): single and multiple choice, open text (canary as the only accepted answer), 8-item ordering, 8 × 8 matching
 * and a texture question over the seeded model.
 */
async function shuffleQuiz(alice: APIRequestContext): Promise<Created> {
  const name = `Kvíz klíče ${randomUUID().slice(0, 8)}`;
  const texture = await seededTexture(alice);
  const created = await json<{ id: string; version: number }>(
    await alice.post('/api/quizzes', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: {
        name,
        description: 'Kvíz pro e2e ochrany klíče (M3-12).',
        chapterId: null,
        timeLimit: 0,
        maxAttempts: null,
        showCorrectAnswers: false,
        questions: [
          {
            type: 'SINGLE_CHOICE',
            questionText: 'Který obratel nese lebku?',
            points: 1,
            options: [item('s', 'Atlas', 0), item('s', 'Čepovec', 1)],
            key: { type: 'SINGLE_CHOICE', correctItemId: 's0' },
          },
          {
            type: 'MULTIPLE_CHOICE',
            questionText: 'Které obratle jsou krční?',
            points: 1,
            options: [item('m', 'Atlas', 0), item('m', 'Th1', 1), item('m', 'Čepovec', 2)],
            key: { type: 'MULTIPLE_CHOICE', correctItemIds: ['m0', 'm2'] },
          },
          {
            type: 'TEXTURE_CLICK',
            questionText: 'Označte na modelu oblast.',
            points: 1,
            modelId: texture.modelId,
            textureId: texture.textureId,
            key: { type: 'TEXTURE_CLICK', areaId: texture.areaId },
          },
          {
            type: 'OPEN_TEXT',
            questionText: 'Napište heslo.',
            points: 1,
            key: { type: 'OPEN_TEXT', acceptableAnswers: [CANARY], exactMatch: false },
          },
          {
            type: 'ORDERING',
            questionText: 'Seřaďte obratle shora dolů.',
            points: 1,
            items: EIGHT.map((text, i) => item('o', text, i)),
            key: { type: 'ORDERING', correctOrder: EIGHT.map((_, i) => `o${i}`) },
          },
          {
            type: 'MATCHING',
            questionText: 'Přiřaďte obratli jeho pořadí.',
            points: 1,
            leftItems: EIGHT.map((text, i) => item('l', text, i)),
            rightItems: EIGHT.map((_, i) => item('r', `Pozice ${i + 1}`, i)),
            key: { type: 'MATCHING', correctMatches: Object.fromEntries(EIGHT.map((_, i) => [`l${i}`, `r${i}`])) },
          },
        ],
      },
    }),
    `create ${name}`,
  );
  await json(await alice.post(`/api/quizzes/${created.id}/publish`, { data: { version: created.version } }), 'publish');
  return { id: created.id, name };
}

interface AttemptQuestion {
  questionId: string;
  type: string;
  items?: { text: string }[];
  rightItems?: { text: string }[];
}
interface Attempt {
  attemptId: string;
  questions: AttemptQuestion[];
}

/** Starts, saves one answer, reads, submits; returns every response body the student got, and the result id. */
async function studentRun(student: APIRequestContext, quizId: string) {
  const bodies: { what: string; body: string }[] = [];
  const keep = async (what: string, response: Awaited<ReturnType<APIRequestContext['get']>>) => {
    const body = await response.text();
    bodies.push({ what, body });
    expect(response.ok(), `${what}: ${response.status()} ${body}`).toBe(true);
    return JSON.parse(body) as unknown;
  };
  const attempt = (await keep('start', await student.post('/api/attempts', { data: { quizId } }))) as Attempt;
  const open = attempt.questions.find((q) => q.type === 'OPEN_TEXT')!;
  await keep(
    'save',
    await student.put(`/api/attempts/${attempt.attemptId}/answers/${open.questionId}`, {
      data: { clientSeq: 1, answer: { type: 'OPEN_TEXT', text: 'nevím' } },
    }),
  );
  await keep('state', await student.get(`/api/attempts?quizId=${quizId}`));
  await keep('read', await student.get(`/api/attempts/${attempt.attemptId}`));
  const result = (await keep(
    'submit',
    await student.post(`/api/attempts/${attempt.attemptId}/submit`, {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { answers: [] },
    }),
  )) as { id: string };
  await keep('result', await student.get(`/api/results/${result.id}`));
  await keep('results', await student.get('/api/results?latestPerQuiz=true'));
  await keep('listing', await student.get(`/api/quizzes?name=${encodeURIComponent('Kvíz klíče')}`));
  await keep('summary', await student.get(`/api/quizzes/${quizId}/summary`));
  return { attempt, resultId: result.id, bodies };
}

test.describe('answer key on the stack (M3-12, PLAN-M3 §4)', { tag: ['@quizzes', '@stack'] }, () => {
  let alice: APIRequestContext;
  let bart: APIRequestContext;
  test.beforeAll(async () => {
    alice = await apiAs('alice');
    bart = await apiAs('bart');
  });
  test.afterAll(async () => {
    await alice.dispose();
    await bart.dispose();
  });

  test('S1: no student response carries the canary or a key field name; the questions only through the attempt', async () => {
    test.setTimeout(60_000);
    const quiz = await shuffleQuiz(alice);
    const run = await studentRun(bart, quiz.id);
    expect(run.bodies.map((b) => b.what)).toEqual([
      'start',
      'save',
      'state',
      'read',
      'submit',
      'result',
      'results',
      'listing',
      'summary',
    ]);
    // All six types reached the student (otherwise a key field name below would never meet its question).
    expect(new Set(run.attempt.questions.map((q) => q.type)).size).toBe(6);
    for (const { what, body } of run.bodies) {
      expect(body, `${what} carries the key`).not.toContain(CANARY);
      for (const field of KEY_FIELDS) expect(body, `${what} names the key field ${field}`).not.toContain(field);
    }
    // Positive control: the canary is really in the key (the owner reads it), so its absence above means something.
    expect(await (await alice.get(`/api/quizzes/${quiz.id}/with-answers`)).text()).toContain(CANARY);
    expect((await bart.get(`/api/quizzes/${quiz.id}`)).status()).toBe(403);
    expect((await bart.get(`/api/quizzes/${quiz.id}/with-answers`)).status()).toBe(403);
  });

  test('S2: 8 ordering items and 8 right items never come in the author order (server shuffle per attempt)', async () => {
    test.setTimeout(60_000);
    const quiz = await shuffleQuiz(alice);
    const { attempt } = await studentRun(bart, quiz.id);
    const ordering = attempt.questions.find((q) => q.type === 'ORDERING')!;
    const matching = attempt.questions.find((q) => q.type === 'MATCHING')!;
    const shown = ordering.items!.map((i) => i.text);
    expect([...shown].sort()).toEqual([...EIGHT].sort()); // all of them, …
    expect(shown).not.toEqual(EIGHT); // … never as the author ordered them (that order is the key, QZ-017)
    const right = matching.rightItems!.map((i) => i.text);
    expect(right).not.toEqual(EIGHT.map((_, i) => `Pozice ${i + 1}`));
  });

  test("S6: another student's result is not bart's (API and page), not dana's; the admin reads it", async ({
    page,
    context,
  }) => {
    test.setTimeout(90_000);
    const quiz = await shuffleQuiz(alice);
    // dana (a teacher) writes alice's quiz as a student would: the result is hers, the quiz alice's.
    const dana = await apiAs('dana');
    const carol = await apiAs('carol');
    try {
      const { resultId } = await studentRun(dana, quiz.id);
      // result.read-others: a student is denied with 403 (no denyAs in the matrix, DEVCR-M3-12 NIT-3).
      expect((await bart.get(`/api/results/${resultId}`)).status()).toBe(403);
      // The quiz's owner (R49) reads it once assessment's owner projection has the quiz (QuizChanged through the
      // outbox, "usually within a second", ADR 0006 R49 AS-05): polled, never a fixed wait.
      await expect
        .poll(async () => (await alice.get(`/api/results/${resultId}`)).status(), { timeout: 20_000 })
        .toBe(200);
      expect((await carol.get(`/api/results/${resultId}`)).status()).toBe(200); // the admin, audited
      const { resultId: bartsResult } = await studentRun(bart, quiz.id);
      expect((await dana.get(`/api/results/${bartsResult}`)).status()).toBe(403); // another teacher

      await useSession(context, 'bart');
      await page.goto(`/quizzes/vysledky/${resultId}`);
      await expect(page.getByText(texts['quiz-player'].result.loadFailed)).toBeVisible();
      await expect(page.locator('body')).not.toContainText('nevím');
    } finally {
      await dana.dispose();
      await carol.dispose();
    }
  });
});
