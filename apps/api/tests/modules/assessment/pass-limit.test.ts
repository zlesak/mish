// #1021 (ASM-075): the pass limit of a quiz is kept in the attempt at its start, and in its result.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  ATTEMPTS_COLLECTION,
  RESULTS_COLLECTION,
  type AttemptDocument,
  type ResultDocument,
} from '../../../src/modules/assessment/attempt';
import { expectShape, fullQuiz, startHarness, type Harness } from './harness.fixture';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.t.db.collection(ATTEMPTS_COLLECTION).deleteMany({});
  await h.t.db.collection(RESULTS_COLLECTION).deleteMany({});
  h.quizzes.quizzes.clear();
  h.quizzes.put('quiz-1', { quiz: fullQuiz({ passPercent: 80 }) });
  h.clock.set('2026-01-15T10:00:00.000Z');
});

const bart = () => h.auth('bart', ['student']);
const alice = () => h.auth('alice', ['teacher']);
const start = async () =>
  h
    .http()
    .post('/api/attempts')
    .set(await bart())
    .send({ quizId: 'quiz-1' });
const submit = async (id: string) =>
  h
    .http()
    .post(`/api/attempts/${id}/submit`)
    .set({ ...(await bart()), 'Idempotency-Key': `pass-${id}` })
    .send({ answers: [] });
const get = async (url: string, who = bart) =>
  h
    .http()
    .get(url)
    .set(await who());

describe('the limit of an attempt (#1021)', () => {
  it('is the limit at its start: a later change of the quiz moves neither the attempt nor its result', async () => {
    const started = await start();
    expect(started.status).toBe(201);
    expectShape('Attempt', started.body);
    expect(started.body.passPercent).toBe(80);
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ passPercent: 95 }) });
    const state = await get('/api/attempts?quizId=quiz-1');
    expect(state.body.running.passPercent).toBe(80);
    const done = await submit(started.body.attemptId);
    expect(done.status).toBe(201);
    expect(done.body.passPercent).toBe(80);
    const listed = await get('/api/results?quizId=quiz-1');
    expect(listed.body.elements[0].passPercent).toBe(80);
  });

  it('is 60 for an attempt and a result stored without it', async () => {
    const started = await start();
    const attempts = h.t.db.collection<AttemptDocument>(ATTEMPTS_COLLECTION);
    await attempts.updateOne({ _id: started.body.attemptId }, { $unset: { passPercent: '' } });
    const done = await submit(started.body.attemptId);
    expect(done.body.passPercent).toBe(60);
    const results = h.t.db.collection<ResultDocument>(RESULTS_COLLECTION);
    await results.updateOne({ _id: done.body.id }, { $unset: { passPercent: '' } });
    expect((await get(`/api/results/${done.body.id}`)).body.passPercent).toBe(60);
  });

  it('goes with the last and the best result of a student in the teacher list, each its own', async () => {
    const first = await start();
    await submit(first.body.attemptId);
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ passPercent: 95 }) });
    h.clock.set('2026-01-16T10:00:00.000Z');
    const second = await start();
    await submit(second.body.attemptId);
    await h.t.db
      .collection<ResultDocument>(RESULTS_COLLECTION)
      .updateOne({ attemptId: first.body.attemptId }, { $set: { percentage: 90 } });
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
    const res = await get('/api/results/students?quizId=quiz-1', alice);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.elements[0].last.passPercent).toBe(95);
    expect(res.body.elements[0].best.passPercent).toBe(80);
  });

  it('takes a passed attempt as the best before a higher percentage that failed, also in the order by the best', async () => {
    const attempt = async (who: () => Promise<Record<string, string>>, day: number, points: number, limit: number) => {
      h.clock.set(`2026-01-${day}T10:00:00.000Z`);
      const key = `best-${day}`;
      const started = await h
        .http()
        .post('/api/attempts')
        .set({ ...(await who()), 'Idempotency-Key': key })
        .send({ quizId: 'quiz-1' });
      await h
        .http()
        .post(`/api/attempts/${started.body.attemptId}/submit`)
        .set({ ...(await who()), 'Idempotency-Key': `pass-${key}` })
        .send({ answers: [] });
      await h.t.db
        .collection<ResultDocument>(RESULTS_COLLECTION)
        .updateOne(
          { attemptId: started.body.attemptId },
          { $set: { totalScore: points, maxScore: 100, percentage: points, passPercent: limit } },
        );
    };
    const bert = () => h.auth('bert', ['student']);
    // bart: 60 of 100 passed the limit 60 and fails the later limit 90. bert: a failed 80 % and a passed 70 %.
    await attempt(bart, 15, 60, 60);
    await attempt(bart, 16, 60, 90);
    await attempt(bert, 17, 70, 60);
    await attempt(bert, 18, 80, 90);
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
    const res = await get('/api/results/students?quizId=quiz-1&sortBy=bestPercentage&sortDir=desc', alice);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = res.body.elements as { userId: string; best: { percentage: number; passPercent: number } }[];
    expect(rows.map((r) => [r.userId, r.best.percentage, r.best.passPercent])).toEqual([
      ['bert', 70, 60],
      ['bart', 60, 60],
    ]);
  });
});
