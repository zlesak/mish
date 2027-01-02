// QZ-095, ASM-099 (#1013): an attempt takes the limit its student has at the moment it starts, and keeps it.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ATTEMPTS_COLLECTION, RESULTS_COLLECTION } from '../../../src/modules/assessment/attempt';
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
  h.quizzes.ownLimits.clear();
  h.quizzes.put('quiz-1', { quiz: fullQuiz({ timeLimit: 10 }) });
  h.clock.set('2026-01-15T11:00:00.000Z');
});

const as = (sub: string) => h.auth(sub, ['student']);
const start = async (sub = 'bart') =>
  h
    .http()
    .post('/api/attempts')
    .set(await as(sub))
    .send({ quizId: 'quiz-1' });
const get = async (url: string, sub = 'bart') =>
  h
    .http()
    .get(url)
    .set(await as(sub));

describe('more time at an attempt', () => {
  it('a longer limit sets the end, and a later change does not touch the running attempt', async () => {
    h.quizzes.ownLimits.set('quiz-1/bart', 20);
    const first = await start();
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ timeLimit: 20, deadline: '2026-01-15T11:20:00.000Z', remainingSeconds: 1200 });
    h.quizzes.ownLimits.clear();
    h.clock.set('2026-01-15T11:15:00.000Z');
    expect((await start()).body).toMatchObject({ timeLimit: 20, remainingSeconds: 300 });
    const state = await get('/api/attempts?quizId=quiz-1');
    expect(state.body.running).toMatchObject({ timeLimit: 20 });
    expect(state.body.ownTimeLimit).toBeUndefined();
    expectShape('QuizAttemptState', state.body);
    expect((await start('bert')).body).toMatchObject({ timeLimit: 10 });
  });

  it('no limit: no end, and it is not closed after the quiz limit', async () => {
    h.quizzes.ownLimits.set('quiz-1/bart', 0);
    const first = await start();
    expect(first.body).toMatchObject({ timeLimit: 0, deadline: null, remainingSeconds: null });
    h.clock.set('2026-01-16T11:00:00.000Z');
    expect((await get(`/api/attempts/${first.body.attemptId}`)).body.state).toBe('in-progress');
  });

  it('tells a student her own limit before a start, and nobody else', async () => {
    h.quizzes.ownLimits.set('quiz-1/bart', 15);
    const mine = await get('/api/attempts?quizId=quiz-1');
    expect(mine.body).toMatchObject({ attemptsUsed: 0, running: null, ownTimeLimit: 15 });
    expectShape('QuizAttemptState', mine.body);
    expect((await get('/api/attempts?quizId=quiz-1', 'bert')).body.ownTimeLimit).toBeUndefined();
  });
});
