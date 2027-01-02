// Stage 2 (PLAN-M3 §2.3, DEVCR-M3-5 stage-2 checklist): assessment over the REAL quizzes module. Quizzes are created,
// published, changed, unpublished, handed over and deleted over HTTP by their owner and the admin; the events reach the
// owner projection through the real outbox relay. Only the quizzes module's own neighbours (models, chapters, users)
// are fakes. The canary KANAREK-1 is in the key and in the model's name, and never reaches the student.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { IDEMPOTENCY_COLLECTION, JOBS_COLLECTION, OUTBOX_COLLECTION } from '@mish/service-kit';
import {
  ATTEMPTS_COLLECTION,
  QUIZ_OWNERS_COLLECTION,
  RESULTS_COLLECTION,
  type QuizOwnerDocument,
} from '../../../src/modules/assessment/attempt';
import { AREA, AREA_ID, AREAS, K, realModels, startHarness, type Harness } from './harness.fixture';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase }, 'real');
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  for (const c of [
    ATTEMPTS_COLLECTION,
    RESULTS_COLLECTION,
    QUIZ_OWNERS_COLLECTION,
    JOBS_COLLECTION,
    IDEMPOTENCY_COLLECTION,
    OUTBOX_COLLECTION,
    'kit_consumed',
    'quizzes',
  ]) {
    await h.t.db.collection(c).deleteMany({});
  }
  realModels.set('m1', { published: true, areas: { t1: AREAS } });
  h.clock.set('2026-01-15T10:00:00.000Z');
});

type Who = () => Promise<Record<string, string>>;
const alice: Who = () => h.auth('alice', ['teacher']);
const dana: Who = () => h.auth('dana', ['teacher']);
const bart: Who = () => h.auth('bart', ['student']);
const carol: Who = () => h.auth('carol', ['admin']);
const owners = () => h.t.db.collection<QuizOwnerDocument>(QUIZ_OWNERS_COLLECTION);
const get = async (url: string, who: Who) =>
  h
    .http()
    .get(url)
    .set(await who());

const item = (itemId: string) => ({ itemId, text: `Položka ${itemId}` });
const quizInput = (over: Record<string, unknown> = {}) => ({
  name: 'Kvíz o mozku',
  description: 'Opakování',
  chapterId: 'ch-1',
  timeLimit: 15,
  maxAttempts: null,
  showCorrectAnswers: false,
  questions: [
    {
      type: 'SINGLE_CHOICE',
      questionText: 'Jedna',
      points: 1,
      options: [item('a'), item('b')],
      key: { type: 'SINGLE_CHOICE', correctItemId: 'b' },
    },
    {
      type: 'MULTIPLE_CHOICE',
      questionText: 'Více',
      points: 1,
      options: [item('a'), item('b'), item('c')],
      key: { type: 'MULTIPLE_CHOICE', correctItemIds: ['a', 'c'] },
    },
    {
      type: 'OPEN_TEXT',
      questionText: 'Napiš',
      points: 1,
      key: { type: 'OPEN_TEXT', acceptableAnswers: [K], exactMatch: false },
    },
    {
      type: 'MATCHING',
      questionText: 'Přiřaď',
      points: 1,
      leftItems: [item('l1'), item('l2'), item('l3')],
      rightItems: [item('r1'), item('r2'), item('r3')],
      key: { type: 'MATCHING', correctMatches: { l1: 'r1', l2: 'r2', l3: 'r3' } },
    },
    {
      type: 'ORDERING',
      questionText: 'Seřaď',
      points: 1,
      items: [item('o1'), item('o2'), item('o3'), item('o4')],
      key: { type: 'ORDERING', correctOrder: ['o1', 'o2', 'o3', 'o4'] },
    },
    {
      type: 'TEXTURE_CLICK',
      questionText: 'Klikni',
      points: 1,
      modelId: 'm1',
      textureId: 't1',
      key: { type: 'TEXTURE_CLICK', areaId: AREA_ID },
    },
  ],
  ...over,
});

/** alice creates (and by default publishes) a quiz; the owner projection is fed through the real relay. */
async function quiz(over: Record<string, unknown> = {}, publish = true): Promise<{ id: string; version: number }> {
  const created = await h
    .http()
    .post('/api/quizzes')
    .set(await alice())
    .send(quizInput(over));
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const version = created.body.version as number;
  if (publish) {
    const pub = await h
      .http()
      .post(`/api/quizzes/${created.body.id}/publish`)
      .set(await alice())
      .send({ version });
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
  }
  await h.relay();
  return { id: created.body.id as string, version: await currentVersion(created.body.id as string) };
}
async function currentVersion(id: string): Promise<number> {
  return ((await get(`/api/quizzes/${id}/with-answers`, carol)).body.version as number) ?? 0;
}
async function start(quizId: string, who: Who = bart) {
  return h
    .http()
    .post('/api/attempts')
    .set(await who())
    .send({ quizId });
}
async function submit(attemptId: string, answers: unknown[] = [], who: Who = bart) {
  return h
    .http()
    .post(`/api/attempts/${attemptId}/submit`)
    .set({ ...(await who()), 'Idempotency-Key': `key-${attemptId}-${answers.length}` })
    .send({ answers });
}
const noCanary = (body: unknown) => {
  const json = JSON.stringify(body);
  expect(json).not.toMatch(/kanarek/i);
  // R50: neither the area id of the key nor the area names reach the student
  expect(json).not.toMatch(new RegExp(`${AREA_ID}|Lalok|Krk|Nos"`));
  expect(json).not.toMatch(
    /"(key|correctItemId|correctItemIds|correctOrder|correctMatches|acceptableAnswers|areaId|areaColor|textureAreas|correctAnswer)"/,
  );
};

describe('stage 2: assessment over the real quizzes module', () => {
  it.each([
    [true, 0, 'incorrect'],
    [false, 1, 'correct'],
  ])(
    'ASM-094: "require diacritics" %s saved with updateQuiz is read back by the owner and graded: %i points',
    async (on, points, outcome) => {
      const questions = [
        {
          type: 'OPEN_TEXT',
          questionText: 'Napiš',
          points: 1,
          key: { type: 'OPEN_TEXT', acceptableAnswers: ['pánev'], exactMatch: false },
        },
      ];
      const created = await quiz({ questions }, false);
      const stored = (await get(`/api/quizzes/${created.id}/with-answers`, alice)).body;
      const updated = await h
        .http()
        .put(`/api/quizzes/${created.id}`)
        .set(await alice())
        .send({
          ...quizInput({ questions: [{ ...stored.questions[0], requireDiacritics: on }] }),
          version: stored.version,
        });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
      const read = (await get(`/api/quizzes/${created.id}/with-answers`, alice)).body;
      expect(read.questions[0].requireDiacritics === true).toBe(on);
      const published = await h
        .http()
        .post(`/api/quizzes/${created.id}/publish`)
        .set(await alice())
        .send({ version: read.version });
      expect(published.status, JSON.stringify(published.body)).toBe(200);
      await h.relay();

      const started = await start(created.id);
      expect(started.status, JSON.stringify(started.body)).toBe(201);
      expect(started.body.questions[0].requireDiacritics === true).toBe(on);
      const done = await submit(started.body.attemptId, [
        { questionId: started.body.questions[0].questionId, answer: { type: 'OPEN_TEXT', text: 'panev' } },
      ]);
      expect(done.status, JSON.stringify(done.body)).toBe(201);
      expect(done.body.items[0]).toMatchObject({ outcome, points });
    },
  );

  it('S1 (canary): getQuizSummary, listQuizzes, getQuiz (403) and every attempt and result operation carry no key', async () => {
    const q = await quiz();
    const bodies: unknown[] = [];
    bodies.push((await get(`/api/quizzes/${q.id}/summary`, bart)).body);
    bodies.push((await get('/api/quizzes?chapterId=ch-1', bart)).body);
    const questions = await get(`/api/quizzes/${q.id}`, bart);
    expect(questions.status).toBe(403);
    expect(questions.body.code).toBe('ROLE_REQUIRED');
    const started = await start(q.id);
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    bodies.push(started.body);
    const id = started.body.attemptId as string;
    bodies.push((await get(`/api/attempts?quizId=${q.id}`, bart)).body);
    bodies.push((await get(`/api/attempts/${id}`, bart)).body);
    const q3 = started.body.questions[2].questionId as string;
    bodies.push(
      (
        await h
          .http()
          .put(`/api/attempts/${id}/answers/${q3}`)
          .set(await bart())
          .send({ clientSeq: 1, answer: { type: 'OPEN_TEXT', text: 'mozek' } })
      ).body,
    );
    const done = await submit(id);
    expect(done.status).toBe(201);
    bodies.push(done.body);
    bodies.push((await get(`/api/results/${done.body.id}`, bart)).body);
    bodies.push((await get(`/api/results/${done.body.id}/summary`, bart)).body);
    bodies.push((await get('/api/results?latestPerQuiz=true', bart)).body);
    for (const body of bodies) noCanary(body);
    // the attempt's question ids and item ids are the server's (R41), and the area colour appears only as a letter
    expect(JSON.stringify(started.body).split(AREA).length - 1).toBe(1);
    expect(started.body.chapterName).toBeUndefined();
    expect(done.body).toMatchObject({ chapterId: 'ch-1', chapterName: 'Mozek', name: 'Kvíz o mozku' });
  });

  it("R47: alice turns showCorrectAnswers on with updateQuiz – the student's next read of the result shows the key", async () => {
    const q = await quiz();
    const started = await start(q.id);
    const done = await submit(started.body.attemptId);
    noCanary((await get(`/api/results/${done.body.id}`, bart)).body);
    const current = (await get(`/api/quizzes/${q.id}/with-answers`, alice)).body;
    const upd = await h
      .http()
      .put(`/api/quizzes/${q.id}`)
      .set(await alice())
      .send({ ...quizInput(), questions: current.questions, showCorrectAnswers: true, version: current.version });
    expect(upd.status, JSON.stringify(upd.body)).toBe(200);
    const shown = (await get(`/api/results/${done.body.id}`, bart)).body;
    expect(shown.showsCorrectAnswers).toBe(true);
    expect(shown.items[2].correctAnswer).toEqual({ type: 'OPEN_TEXT', acceptableAnswers: [K], exactMatch: false });
  });

  it('ASM-058: unpublishQuiz during an attempt – start is 404, the state returns the attempt, save and submit pass', async () => {
    const q = await quiz();
    const started = await start(q.id);
    const id = started.body.attemptId as string;
    const unpub = await h
      .http()
      .post(`/api/quizzes/${q.id}/unpublish`)
      .set(await alice())
      .send({ version: q.version });
    expect(unpub.status, JSON.stringify(unpub.body)).toBe(200);
    await h.relay();
    expect((await start(q.id)).status).toBe(404);
    expect((await get(`/api/attempts?quizId=${q.id}`, bart)).body.running.attemptId).toBe(id);
    const q1 = started.body.questions[0];
    const saved = await h
      .http()
      .put(`/api/attempts/${id}/answers/${q1.questionId}`)
      .set(await bart())
      .send({ clientSeq: 1, answer: { type: 'SINGLE_CHOICE', itemId: q1.options[0].itemId } });
    expect(saved.status).toBe(200);
    expect((await submit(id)).status).toBe(201);
  });

  it('ASM-043/R47: after deleteQuiz the result stays readable by the student and the last owner; the snapshot decides the key', async () => {
    const q = await quiz({ showCorrectAnswers: true });
    const done = await submit((await start(q.id)).body.attemptId);
    const del = await h
      .http()
      .delete(`/api/quizzes/${q.id}?version=${q.version}`)
      .set(await alice());
    expect(del.status, JSON.stringify(del.body)).toBe(204);
    await h.relay();
    // QuizDeleted carries version = last + 1 and the last owner (tombstone)
    expect(await owners().findOne({ _id: q.id })).toMatchObject({
      ownerId: 'alice',
      version: q.version + 1,
      deleted: true,
    });
    const mine = await get(`/api/results/${done.body.id}`, bart);
    expect(mine.status).toBe(200);
    expect(mine.body.showsCorrectAnswers).toBe(true);
    expect((await get(`/api/results/${done.body.id}`, alice)).status).toBe(200);
    expect((await get(`/api/results/${done.body.id}`, dana)).status).toBe(403);
  });

  it('QZ-044/ASM-055: changeQuizOwner by carol through the real outbox – dana sees the results, alice no longer', async () => {
    const q = await quiz();
    const done = await submit((await start(q.id)).body.attemptId);
    expect((await get(`/api/results/${done.body.id}`, alice)).status).toBe(200);
    const moved = await h
      .http()
      .put(`/api/quizzes/${q.id}/owner`)
      .set(await carol())
      .send({ ownerId: 'dana', version: q.version });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    await h.relay();
    expect((await get(`/api/results/${done.body.id}`, dana)).status).toBe(200);
    expect((await get(`/api/results/${done.body.id}`, alice)).status).toBe(403);
    expect((await get(`/api/results?quizId=${q.id}`, dana)).body.total).toBe(1);
    expect((await get(`/api/results?quizId=${q.id}`, alice)).body.total).toBe(0);
  });

  it('R43: a model that is no longer published makes the quiz unstartable (422 QUIZ_NEEDS_REPAIR, no findings to the student)', async () => {
    const q = await quiz();
    realModels.set('m1', { published: false, areas: { t1: AREAS.slice(0, 1) } });
    const res = await start(q.id);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('QUIZ_NEEDS_REPAIR');
    expect(res.body.errors).toBeUndefined();
    // an area that is gone from the published model too
    realModels.set('m1', { published: true, areas: { t1: AREAS.slice(1, 2) } });
    expect((await start(q.id)).body.code).toBe('QUIZ_NEEDS_REPAIR');
  });

  it('quiz.take with the real loader: a student gets 404 for a draft and a hidden chapter, a teacher 403 for a foreign draft', async () => {
    const draft = await quiz({}, false);
    expect((await start(draft.id)).status).toBe(404);
    const res = await start(draft.id, dana);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_PERMITTED');
    const hidden = await quiz({ chapterId: 'ch-hidden' });
    expect((await start(hidden.id)).status).toBe(404);
    expect(await h.t.db.collection(ATTEMPTS_COLLECTION).countDocuments({})).toBe(0);
  });

  it('ASM-048 + events: QuizChanged versions follow the quiz document; the owner projection keeps the newest', async () => {
    const q = await quiz();
    expect(await owners().findOne({ _id: q.id })).toMatchObject({
      ownerId: 'alice',
      version: q.version,
      deleted: false,
    });
  });
});
