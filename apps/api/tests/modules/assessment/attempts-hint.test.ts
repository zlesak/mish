// #1045: the teacher's hint of an open question reaches the student with the attempt and its result.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { ATTEMPTS_COLLECTION, type AttemptDocument } from '../../../src/modules/assessment/attempt';
import { expectShape, fullQuiz, K, startHarness, type Harness } from './harness.fixture';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(async () => {
  await h.close();
});

const HINT = 'Odpovězte latinsky.';
const withHint = () => {
  const quiz = fullQuiz();
  return {
    quiz: { ...quiz, questions: quiz.questions.map((q) => (q.type === 'OPEN_TEXT' ? { ...q, placeholder: HINT } : q)) },
  };
};
const KEYS = ['number', 'points', 'questionId', 'questionText', 'type'];

beforeEach(async () => {
  await h.t.db.collection(ATTEMPTS_COLLECTION).deleteMany({});
  h.quizzes.quizzes.clear();
  h.quizzes.put('quiz-1', withHint());
  h.clock.set('2026-01-15T10:00:00.000Z');
});

const bart = () => h.auth('bart', ['student']);
const start = async () =>
  h
    .http()
    .post('/api/attempts')
    .set(await bart())
    .send({ quizId: 'quiz-1' });
const read = async (id: string) =>
  h
    .http()
    .get(`/api/attempts/${id}`)
    .set(await bart());
const submit = async (id: string) =>
  h
    .http()
    .post(`/api/attempts/${id}/submit`)
    .set({ ...(await bart()), 'Idempotency-Key': `hint-${id}` })
    .send({ answers: [{ questionId: 'q3', answer: { type: 'OPEN_TEXT', text: K } }] });
type Open = Record<string, unknown>;

describe('the hint of an open question (#1045)', () => {
  it('goes with the started, resumed and submitted attempt; the question holds exactly these keys', async () => {
    const started = await start();
    expect(started.status).toBe(201);
    expectShape('Attempt', started.body);
    const resumed = await read(started.body.attemptId);
    const done = await submit(started.body.attemptId);
    expect(done.status).toBe(201);
    for (const question of [
      started.body.questions[2],
      resumed.body.questions[2],
      done.body.items[2].question,
    ] as Open[]) {
      expect(Object.keys(question).sort()).toEqual([...KEYS, 'placeholder'].sort());
      expect(question['placeholder']).toBe(HINT);
    }
    expect(JSON.stringify([started.body, resumed.body])).not.toContain(K);
  });

  it('an attempt started without it in its snapshot still opens and is graded', async () => {
    h.quizzes.put('quiz-1');
    const started = await start();
    const id = started.body.attemptId as string;
    const stored = await h.t.db.collection<AttemptDocument>(ATTEMPTS_COLLECTION).findOne({ _id: id });
    expect(stored!.snapshot.questions[2]).not.toHaveProperty('placeholder');
    h.quizzes.put('quiz-1', withHint());
    const resumed = await read(id);
    expect(Object.keys(resumed.body.questions[2] as Open).sort()).toEqual(KEYS);
    const done = await submit(id);
    expect(done.status).toBe(201);
    expect(done.body.items[2]).toMatchObject({ outcome: 'correct', points: 4 });
    expect(done.body.items[2].question).not.toHaveProperty('placeholder');
  });
});
