// listQuizResultStudents (#1000): the attempts of listQuizResults, one row for a student. Access is the list's own.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  QUIZ_OWNERS_COLLECTION,
  RESULTS_COLLECTION,
  type QuizOwnerDocument,
  type ResultDocument,
} from '../../../src/modules/assessment/attempt';
import { expectShape, startHarness, type Harness } from './harness.fixture';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(async () => {
  await h.close();
});

const alice = () => h.auth('alice', ['teacher']);
const dana = () => h.auth('dana', ['teacher']);
const bart = () => h.auth('bart', ['student']);
const carol = () => h.auth('carol', ['admin']);

function result(id: string, userId: string, userName: string, percentage: number, day: number, learner = true) {
  return {
    _id: id,
    quizId: 'quiz-1',
    attemptId: `att-${id}`,
    attemptNumber: day,
    userId,
    userName,
    userNameKey: userName.toLowerCase().normalize('NFD').replace(/\p{M}/gu, ''),
    name: 'Kvíz',
    nameKey: 'kviz',
    chapterId: null,
    chapterName: null,
    completion: 'submitted',
    maxScore: 10,
    totalScore: percentage / 10,
    percentage,
    showCorrectAnswers: false,
    items: [],
    created: new Date(Date.UTC(2026, 0, day)),
    learner,
  } satisfies ResultDocument;
}

beforeEach(async () => {
  const db = h.t.db;
  await db.collection(RESULTS_COLLECTION).deleteMany({});
  await db.collection(QUIZ_OWNERS_COLLECTION).deleteMany({});
  await db
    .collection<QuizOwnerDocument>(QUIZ_OWNERS_COLLECTION)
    .insertOne({ _id: 'quiz-1', ownerId: 'alice', version: 1, deleted: false });
  await db
    .collection<ResultDocument>(RESULTS_COLLECTION)
    .insertMany([
      result('z1', 'u-z', 'Žofie Malá', 90, 1),
      result('z2', 'u-z', 'Žofie Malá', 40, 3),
      result('a1', 'u-a', 'Adam Starý', 70, 2),
      result('t1', 'alice', 'Alice', 100, 4, false),
      { ...result('o1', 'u-a', 'Adam Starý', 100, 4), quizId: 'quiz-2' },
    ]);
});

const get = async (query: string, who: () => Promise<Record<string, string>>) =>
  h
    .http()
    .get(`/api/results/students?quizId=quiz-1${query}`)
    .set(await who());
type Row = { userId: string; attemptCount: number; last: { id: string }; best: { id: string } };
const rows = (body: { elements: Row[] }) => body.elements.map((r) => [r.userId, r.attemptCount, r.last.id, r.best.id]);

describe('results of a quiz by student (#1000)', () => {
  it('the owner gets one row a student with the last, the best and the count; a trial of the teacher is not one', async () => {
    const res = await get('', alice);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(rows(res.body)).toEqual([
      ['u-a', 1, 'a1', 'a1'],
      ['u-z', 2, 'z2', 'z1'],
    ]);
    expectShape('QuizResultStudentPage', res.body);
  });

  it('sorts and pages over all students, not over one page', async () => {
    const first = await get('&sortBy=bestPercentage&sortDir=desc&size=1', alice);
    expect(first.body.total).toBe(2);
    expect(rows(first.body)).toEqual([['u-z', 2, 'z2', 'z1']]);
    const second = await get('&sortBy=lastPercentage&sortDir=desc&size=1&page=1', alice);
    expect(rows(second.body)).toEqual([['u-z', 2, 'z2', 'z1']]);
  });

  it('searches the name without diacritics and keeps all attempts of the student', async () => {
    const res = await get('&studentName=zofie', alice);
    expect(res.body.total).toBe(1);
    expect(rows(res.body)).toEqual([['u-z', 2, 'z2', 'z1']]);
  });

  it('shows nobody an attempt the list of attempts does not: other teacher none, a student the own row without a name', async () => {
    expect((await get('', dana)).body).toEqual({ total: 0, page: 0, elements: [] });
    expect((await get('', bart)).body.total).toBe(0);
    const own = await get('', () => h.auth('u-a', ['student']));
    expect(rows(own.body)).toEqual([['u-a', 1, 'a1', 'a1']]);
    expect(own.body.elements[0]).not.toHaveProperty('userName');
    expect((await get('', carol)).body.total).toBe(2);
  });
});
