// QZ-094 over the real `chapters` module: its access rules and its outline of the stored chapter decide the link.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { fullQuiz, startHarness, type Harness } from './harness.fixture';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(
    inject('mongoUrl'),
    { captureLogger, createTestIssuer, testConfig, testDatabase },
    'fake',
    'real',
  );
});
afterAll(() => h.close());

/** Hands in with nothing answered, then reads the result again. */
async function result(sub: string) {
  const as = await h.auth(sub, ['student']);
  const started = await h.http().post('/api/attempts').set(as).send({ quizId: 'tp-real' });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const submitted = await h
    .http()
    .post(`/api/attempts/${started.body.attemptId}/submit`)
    .set(as)
    .set('Idempotency-Key', `key-${started.body.attemptId}`)
    .send({ answers: [] });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
  return (await h.http().get(`/api/results/${submitted.body.id}`).set(as)).body;
}

describe('ASM-096: the link follows the right to read the chapter', () => {
  it('is given to the student the chapter is shared with, and not to another', async () => {
    await h.t.db.collection<{ _id: string }>('chapters').insertOne({
      _id: 'ch-real',
      name: 'Mozek',
      ownerId: 'alice',
      state: 'published',
      accessGrants: [{ target: { type: 'user', userId: 'bart' } }],
      content: { blocks: [{ id: 'sub-kmen', type: 'header', data: { level: 1, text: 'Mozkový <b>kmen</b>' } }] },
    } as never);
    const quiz = fullQuiz({ chapterId: 'ch-real', maxAttempts: null });
    h.quizzes.put('tp-real', {
      quiz: { ...quiz, questions: quiz.questions.map((q) => ({ ...q, subchapterId: 'sub-kmen' })) },
    });
    expect((await result('bart')).items[0].textPlace).toEqual({
      chapterId: 'ch-real',
      subchapterId: 'sub-kmen',
      subchapterName: 'Mozkový kmen',
    });
    const other = await result('bert');
    expect(other.items[0]).not.toHaveProperty('textPlace');
    expect(JSON.stringify(other)).not.toContain('sub-kmen');
  });
});
