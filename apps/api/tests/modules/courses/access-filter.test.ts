import { pendingFilterFor, type PendingFilter, type Principal } from '@mish/service-kit';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { courseReadFilter, readFilter } from '../../../src/modules/courses/access';
import {
  matrix,
  STUDENT,
  TEACHER,
  ADMIN,
  only,
  NOTHING,
  matched,
  expectExpressible,
  seed,
  LIST_OPERATIONS,
} from '../../shared/list-filter.fixture';

let t: TestDatabase;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await seed(t, 'f_groups', [
    { _id: 'mine-manual', ownerId: 'alice', source: 'manual' },
    { _id: 'mine-moodle', ownerId: 'alice', source: 'moodle' },
    { _id: 'other-manual', ownerId: 'bob', source: 'manual' },
  ]);
  const course = (_id: string, state: string, owner: string, chapterIds: string[]) => ({
    _id,
    state,
    ownerIds: [owner],
    chapterIds,
  });
  await seed(t, 'f_courses', [
    course('draft-mine', 'draft', 'alice', []),
    course('draft-seen', 'draft', 'bob', ['seen']),
    course('pub-hidden', 'published', 'bob', ['hidden']),
    course('pub-seen', 'published', 'bob', ['seen']),
  ]);
});
afterAll(async () => {
  await t.close();
});

describe('group and course lists', () => {
  const groups = (f: PendingFilter, p = TEACHER) => matched(t, 'f_groups', readFilter(f, p));
  const visible = { chapterIds: { $in: ['seen'] } };
  const courses = (f: PendingFilter, p = TEACHER) => matched(t, 'f_courses', courseReadFilter(f, p, visible));

  it('groups: each condition and roles', async () => {
    expect(await groups(only('group-owner'))).toEqual(['mine-manual', 'mine-moodle']);
    expect(await groups(only('group-manual'))).toEqual(['mine-manual', 'other-manual']);
    expect(await groups(only('group-owner', 'group-manual'))).toEqual(['mine-manual']);
    expect(await groups(NOTHING)).toEqual([]);
    const list = (p: Principal) => groups(pendingFilterFor(matrix, 'listGroups', p), p);
    expect(await list(STUDENT)).toEqual([]);
    expect(await list(TEACHER)).toEqual(['mine-manual', 'mine-moodle']);
    expect(await list(ADMIN)).toEqual(['mine-manual', 'mine-moodle', 'other-manual']);
  });

  it('courses: each condition and roles', async () => {
    expect(await courses(only('published'))).toEqual(['pub-hidden', 'pub-seen']);
    expect(await courses(only('course-owner'))).toEqual(['draft-mine']);
    expect(await courses(only('course-visible'))).toEqual(['draft-seen', 'pub-seen']);
    expect(await courses(only('published', 'course-visible'))).toEqual(['pub-seen']);
    expect(await courses(NOTHING)).toEqual([]);
    const list = (p: Principal) => courses(pendingFilterFor(matrix, 'listCourses', p), p);
    expect(await list(STUDENT)).toEqual(['pub-seen']);
    expect(await list(TEACHER)).toEqual(['draft-mine', 'draft-seen', 'pub-hidden', 'pub-seen']);
  });
});

it('every condition the matrix puts on a list is one the module can express', async () => {
  const compile = {
    listGroups: readFilter,
    listCourses: (f: PendingFilter, p: Principal) => courseReadFilter(f, p, {}),
  };
  for (const operation of LIST_OPERATIONS.courses) await expectExpressible(operation, compile[operation]);
});

it('a condition the module does not know matches no document', async () => {
  expect(readFilter(only('no-such-condition'), TEACHER)).toBeNull();
  expect(courseReadFilter(only('no-such-condition'), TEACHER, {})).toBeNull();
});
