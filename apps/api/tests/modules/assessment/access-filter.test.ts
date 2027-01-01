import { pendingFilterFor, type PendingFilter, type Principal } from '@mish/service-kit';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { attemptReadFilter, resultReadFilter } from '../../../src/modules/assessment/access';
import {
  matrix,
  STUDENT,
  TEACHER,
  ADMIN,
  only,
  NOTHING,
  ALL,
  matched,
  expectExpressible,
  seed,
  LIST_OPERATIONS,
} from '../../shared/list-filter.fixture';

let t: TestDatabase;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await seed(t, 'f_attempts', [
    { _id: 'hers', userId: 'alice' },
    { _id: 'his', userId: 'bob' },
  ]);
  await seed(t, 'f_results', [
    { _id: 'hers', userId: 'alice', quizId: 'q2' },
    { _id: 'his-on-her-quiz', userId: 'bob', quizId: 'q1' },
    { _id: 'his-on-his-quiz', userId: 'bob', quizId: 'q2' },
  ]);
});
afterAll(async () => {
  await t.close();
});

describe('attempt and result lists', () => {
  const attempts = (f: PendingFilter, p = TEACHER) => matched(t, 'f_attempts', attemptReadFilter(f, p));
  const results = (f: PendingFilter, p = TEACHER) => matched(t, 'f_results', resultReadFilter(f, p, ['q1']));

  it('each condition and roles', async () => {
    expect(await attempts(only('self'))).toEqual(['hers']);
    expect(await attempts(ALL)).toEqual(['hers', 'his']);
    expect(await attempts(NOTHING)).toEqual([]);
    expect(await results(only('self'))).toEqual(['hers']);
    expect(await results(only('quiz-owner'))).toEqual(['his-on-her-quiz']);
    expect(await results(NOTHING)).toEqual([]);
    for (const p of [STUDENT, TEACHER, ADMIN]) {
      expect(await attempts(pendingFilterFor(matrix, 'listMyAttempts', p), p)).toEqual(['hers']);
      expect(await attempts(pendingFilterFor(matrix, 'getQuizAttemptState', p), p)).toEqual(['hers']);
    }
    const list = (p: Principal) => results(pendingFilterFor(matrix, 'listQuizResults', p), p);
    expect(await list(STUDENT)).toEqual(['hers']);
    expect(await list(TEACHER)).toEqual(['hers', 'his-on-her-quiz']);
    expect(await list(ADMIN)).toEqual(['hers', 'his-on-her-quiz', 'his-on-his-quiz']);
  });
});

it('every condition the matrix puts on a list is one the module can express', async () => {
  const compile = {
    listQuizResults: (f: PendingFilter, p: Principal) => resultReadFilter(f, p, []),
    listQuizResultStudents: (f: PendingFilter, p: Principal) => resultReadFilter(f, p, []),
    listMyAttempts: attemptReadFilter,
    getQuizAttemptState: attemptReadFilter,
  };
  for (const operation of LIST_OPERATIONS.assessment) await expectExpressible(operation, compile[operation]);
});

it('a condition the module does not know matches no document', async () => {
  expect(attemptReadFilter(only('no-such-condition'), TEACHER)).toBeNull();
  expect(resultReadFilter(only('no-such-condition'), TEACHER, [])).toBeNull();
});
