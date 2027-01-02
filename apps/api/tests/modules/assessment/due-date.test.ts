// QZ-093, ASM-095 (#1058): the date of a quiz. A closing date refuses only a new attempt, by the server's clock; a result
// is marked late by the date set when it was handed in.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ATTEMPTS_COLLECTION, RESULTS_COLLECTION } from '../../../src/modules/assessment/attempt';
import { expectProblem, expectShape, fullQuiz, startHarness, type Harness } from './harness.fixture';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(async () => {
  await h.close();
});

const DUE = '2026-01-15T12:00:00.000Z';
const closing = (over = {}) => fullQuiz({ dueAt: DUE, closeAfterDue: true, ...over });
const informing = (over = {}) => fullQuiz({ dueAt: DUE, ...over });

beforeEach(async () => {
  await h.t.db.collection(ATTEMPTS_COLLECTION).deleteMany({});
  await h.t.db.collection(RESULTS_COLLECTION).deleteMany({});
  h.quizzes.quizzes.clear();
  h.clock.set('2026-01-15T11:00:00.000Z');
});

const bart = () => h.auth('bart', ['student']);
const alice = () => h.auth('alice', ['teacher']);
let key = 0;
const start = async () =>
  h
    .http()
    .post('/api/attempts')
    .set({ ...(await bart()), 'Idempotency-Key': `due-${++key}` })
    .send({ quizId: 'quiz-1' });
const submit = async (id: string) =>
  h
    .http()
    .post(`/api/attempts/${id}/submit`)
    .set({ ...(await bart()), 'Idempotency-Key': `sub-${id}` })
    .send({ answers: [] });
const get = async (url: string, who = bart) =>
  h
    .http()
    .get(url)
    .set(await who());
const ownedByAlice = async () => {
  await h.publish('QuizChanged', {
    quizId: 'quiz-1',
    name: 'Kvíz',
    state: 'published',
    ownerId: 'alice',
    chapterId: null,
    modelIds: [],
    version: 2,
  });
  await h.relay();
};

describe('a closing date (QZ-093)', () => {
  it('lets an attempt start at the instant itself and refuses one a millisecond later, which takes nothing', async () => {
    h.quizzes.put('quiz-1', { quiz: closing() });
    h.clock.set(DUE);
    const first = await start();
    expect(first.status).toBe(201);
    await submit(first.body.attemptId);
    h.clock.set('2026-01-15T12:00:00.001Z');
    const late = await start();
    expect(late.status).toBe(422);
    expectProblem(late.body);
    expect(late.body).toMatchObject({ code: 'QUIZ_PAST_DUE', params: { dueAt: DUE } });
    expect(await h.t.db.collection(ATTEMPTS_COLLECTION).countDocuments()).toBe(1);
  });

  it('lets an attempt started before be resumed, saved and handed in, and marks it as handed in late', async () => {
    h.quizzes.put('quiz-1', { quiz: closing({ timeLimit: 0 }) });
    const started = await start();
    h.clock.set('2026-01-15T13:00:00.000Z');
    const resumed = await start();
    expect(resumed.status).toBe(200);
    expect(resumed.body.attemptId).toBe(started.body.attemptId);
    const saved = await h
      .http()
      .put(`/api/attempts/${started.body.attemptId}/answers/q3`)
      .set(await bart())
      .send({ clientSeq: 1, answer: { type: 'OPEN_TEXT', text: 'a' } });
    expect(saved.status).toBe(200);
    const done = await submit(started.body.attemptId);
    expect(done.status).toBe(201);
    expectShape('QuizResult', done.body);
    expect(done.body.missedDueAt).toBe(DUE);
    expect((await start()).status).toBe(422);
    expect((await get(`/api/results/${done.body.id}`)).status).toBe(200);
  });

  it('does not refuse an informing date', async () => {
    h.quizzes.put('quiz-1', { quiz: informing() });
    h.clock.set('2026-02-01T00:00:00.000Z');
    expect((await start()).status).toBe(201);
  });

  it('does not limit a trial', async () => {
    h.quizzes.put('quiz-1', { quiz: closing() });
    h.clock.set('2026-02-01T00:00:00.000Z');
    const trial = await h
      .http()
      .post('/api/attempts/trials')
      .set(await alice())
      .send({ quizId: 'quiz-1' });
    expect(trial.status, JSON.stringify(trial.body)).toBe(200);
  });
});

describe('the late mark (ASM-095)', () => {
  const handIn = async () => {
    const started = await start();
    return (await submit(started.body.attemptId)).body;
  };

  it('is by the date set when handed in, and a later change of the date moves none', async () => {
    h.quizzes.put('quiz-1', { quiz: informing() });
    const inTime = await handIn();
    expect(inTime.missedDueAt).toBeNull();
    h.clock.set('2026-01-15T12:30:00.000Z');
    const late = await handIn();
    expect(late.missedDueAt).toBe(DUE);
    h.quizzes.put('quiz-1', { quiz: informing({ dueAt: '2026-01-20T12:00:00.000Z' }) });
    await ownedByAlice();
    expect((await get(`/api/results/${late.id}`)).body.missedDueAt).toBe(DUE);
    const rows = await get('/api/results/students?quizId=quiz-1', alice);
    expectShape('QuizResultStudentPage', rows.body);
    expect(rows.body.elements[0].last.missedDueAt).toBe(DUE);
    const overview = await get('/api/results/overview?quizId=quiz-1', alice);
    expectShape('QuizResultsOverview', overview.body);
    expect(overview.body.lateCount).toBe(1);
  });

  it('takes the date moved while the attempt ran', async () => {
    h.quizzes.put('quiz-1', { quiz: informing({ timeLimit: 0 }) });
    const started = await start();
    h.quizzes.put('quiz-1', { quiz: informing({ dueAt: '2026-01-20T12:00:00.000Z' }) });
    h.clock.set('2026-01-16T12:00:00.000Z');
    expect((await submit(started.body.attemptId)).body.missedDueAt).toBeNull();
  });

  it('is judged at the time limit for an attempt the server closed later', async () => {
    h.quizzes.put('quiz-1', { quiz: informing({ timeLimit: 30 }) });
    const started = await start();
    h.clock.set('2026-01-18T00:00:00.000Z');
    const state = await get(`/api/attempts/${started.body.attemptId}`);
    expect(state.body.state).toBe('closed');
    expect((await get(`/api/results/${state.body.resultId}`)).body.missedDueAt).toBeNull();
  });

  it('keeps the date of the start for a quiz deleted meanwhile', async () => {
    h.quizzes.put('quiz-1', { quiz: informing({ timeLimit: 0 }) });
    const started = await start();
    h.quizzes.quizzes.get('quiz-1')!.deleted = true;
    h.clock.set('2026-01-16T12:00:00.000Z');
    expect((await submit(started.body.attemptId)).body.missedDueAt).toBe(DUE);
  });
});
