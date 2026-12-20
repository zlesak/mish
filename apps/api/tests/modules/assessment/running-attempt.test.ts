// AssessmentPublicApi.runningAttemptModelVersion (AN-7, AN-044, ADR 0008 R77): the analytics ingest keeps a browser
// `area-select` in a quiz only while the caller has a running attempt of that quiz on that model and texture, and
// records the model version the attempt shows (its snapshot), not the one published now (DEVCR-AN-7 MINOR-2).
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { JOBS_COLLECTION } from '@mish/service-kit';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ATTEMPTS_COLLECTION, RESULTS_COLLECTION } from '../../../src/modules/assessment/attempt';
import { startHarness, type Harness } from './harness.fixture';
import { AssessmentPublicApi } from '../../../src/modules/assessment/index';
import { TOLERANCE_MS } from '../../../src/modules/assessment/time';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  for (const c of [ATTEMPTS_COLLECTION, RESULTS_COLLECTION, JOBS_COLLECTION, 'kit_outbox'])
    await h.t.db.collection(c).deleteMany({});
  h.quizzes.quizzes.clear();
  h.quizzes.put('quiz-1');
  h.clock.set('2026-01-15T10:00:00.000Z');
});

const api = () => h.app.get(AssessmentPublicApi, { strict: false });
const running = (sub: string, quizId: string, modelId: string, textureId: string) =>
  api().runningAttemptModelVersion(sub, quizId, modelId, textureId);

async function start(sub: string): Promise<string> {
  const res = await h
    .http()
    .post('/api/attempts')
    .set(await h.auth(sub, ['student']))
    .send({ quizId: 'quiz-1' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.attemptId as string;
}

describe('AssessmentPublicApi.runningAttemptModelVersion (AN-044)', () => {
  it('AN-044: the snapshot’s model version only for the caller’s own running attempt with that model and texture', async () => {
    await start('bart');
    expect(await running('bart', 'quiz-1', 'm1', 't1')).toBe(3);
    expect(await running('bart', 'quiz-1', 'm-other', 't1')).toBeNull();
    expect(await running('bart', 'quiz-1', 'm1', 't-other')).toBeNull();
    expect(await running('bert', 'quiz-1', 'm1', 't1')).toBeNull();
    expect(await running('bart', 'quiz-2', 'm1', 't1')).toBeNull();
  });

  it('MINOR-2: the version is the one frozen in the attempt, even after the model was republished', async () => {
    await start('bart');
    // A republish changes what getModelForQuiz says now; the running attempt keeps its snapshot (R45).
    await h.t.db.collection(ATTEMPTS_COLLECTION).updateOne(
      { userId: 'bart' },
      { $set: { 'snapshot.questions.$[q].model.version': 2 } },
      {
        arrayFilters: [{ 'q.model.modelId': 'm1' }],
      },
    );
    expect(await running('bart', 'quiz-1', 'm1', 't1')).toBe(2);
  });

  it('AN-044: a submitted attempt, or one past its deadline and the tolerance, is not running', async () => {
    const id = await start('bart');
    // fullQuiz: 15 minutes. Inside the tolerance it still counts (ASM-047), past it not, even before the close job ran.
    h.clock.advance(15 * 60_000 + TOLERANCE_MS);
    expect(await running('bart', 'quiz-1', 'm1', 't1')).toBe(3);
    h.clock.advance(1);
    expect(await running('bart', 'quiz-1', 'm1', 't1')).toBeNull();
    h.clock.set('2026-01-15T10:00:00.000Z');
    const submit = await h
      .http()
      .post(`/api/attempts/${id}/submit`)
      .set({ ...(await h.auth('bart', ['student'])), 'Idempotency-Key': 'submit-key-running-1' })
      .send({ answers: [] });
    expect(submit.status, JSON.stringify(submit.body)).toBe(201);
    expect(await running('bart', 'quiz-1', 'm1', 't1')).toBeNull();
  });
});
