import { type PendingFilter, type Principal } from '@mish/service-kit';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { readableQuizFilter, readFilter } from '../../../src/modules/quizzes/access';
import { actionFilter } from '../../../src/shared/action-filter';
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
  const quiz = (_id: string, state: string, ownerId: string | null, chapterId: string | null) => ({
    _id,
    state,
    ownerId,
    chapterId,
  });
  await seed(t, 'f_quizzes', [
    quiz('draft-mine', 'draft', 'alice', null),
    quiz('draft-noowner', 'draft', null, null),
    quiz('pub-free', 'published', 'bob', null),
    quiz('pub-hidden', 'published', 'bob', 'hidden'),
    quiz('pub-readable', 'published', 'bob', 'seen'),
  ]);
});
afterAll(async () => {
  await t.close();
});

describe('quiz lists', () => {
  const run = async (filter: PendingFilter, principal = TEACHER) =>
    matched(t, 'f_quizzes', await readFilter(filter, principal, async () => ['seen']));
  const everything = ['draft-mine', 'draft-noowner', 'pub-free', 'pub-hidden', 'pub-readable'];

  it('each condition', async () => {
    expect(await run(only('published'))).toEqual(['pub-free', 'pub-hidden', 'pub-readable']);
    expect(await run(only('draft'))).toEqual(['draft-mine', 'draft-noowner']);
    expect(await run(only('owner'))).toEqual(['draft-mine']);
    expect(await run(only('not-owner'))).toEqual(everything.filter((id) => id !== 'draft-mine'));
    expect(await run(only('chapter-access'))).toEqual(everything.filter((id) => id !== 'pub-hidden'));
    expect(await run(only('published', 'chapter-access'))).toEqual(['pub-free', 'pub-readable']);
    expect(await run(ALL)).toEqual(everything);
    expect(await run(NOTHING)).toEqual([]);
  });

  it('the plain list per roles (the actions of getQuizSummary)', async () => {
    const of = (p: Principal) => run(readableQuizFilter(matrix, p), p);
    expect(await of(STUDENT)).toEqual(['pub-free', 'pub-readable']);
    expect(await of(TEACHER)).toEqual(everything);
    // Without the teacher role: the own draft too (quiz.read-own), the rest by read-granted and read-others.
    expect(await of(ADMIN)).toEqual(everything);
    const issues = (p: Principal) => run(actionFilter(matrix, 'quiz.list-issues', p), p);
    expect(await issues(STUDENT)).toEqual([]);
    expect(await issues(TEACHER)).toEqual(['draft-mine']);
    expect(await issues(ADMIN)).toEqual(everything);
  });
});

it('every condition the matrix puts on a list is one the module can express', async () => {
  for (const operation of LIST_OPERATIONS.quizzes)
    await expectExpressible(operation, (f, p) => readFilter(f, p, async () => []));
});

it('a condition the module does not know matches no document', async () => {
  expect(await readFilter(only('no-such-condition'), TEACHER, async () => [])).toBeNull();
});
