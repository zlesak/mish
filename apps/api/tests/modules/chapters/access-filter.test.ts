import { pendingFilterFor, type PendingFilter, type Principal } from '@mish/service-kit';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Document } from 'mongodb';
import { readFilter } from '../../../src/modules/chapters/access';
import { actionFilter } from '../../../src/shared/action-filter';
import {
  matrix,
  STUDENT,
  TEACHER,
  ADMIN,
  BOTH,
  only,
  either,
  NOTHING,
  ALL,
  matched,
  expectExpressible,
  seed,
  past,
} from '../../shared/list-filter.fixture';

let t: TestDatabase;

const grant = (target: Document, validTo: Date | null = null) => ({ target, validFrom: null, validTo });
const toAll = grant({ type: 'all-authenticated' });
const collaborator = (right: string) => [{ userId: 'alice', right }];

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  const chapter = (_id: string, state: string, ownerId: string | null, more: Document = {}) => ({
    _id,
    state,
    ownerId,
    accessGrants: [],
    ...more,
  });
  await seed(t, 'f_chapters', [
    chapter('draft-edit', 'draft', 'bob', { collaborators: collaborator('edit') }),
    chapter('draft-granted', 'draft', 'bob', { accessGrants: [toAll] }),
    chapter('draft-mine', 'draft', 'alice'),
    chapter('draft-noowner', 'draft', null),
    chapter('draft-share', 'draft', 'bob', { collaborators: collaborator('share') }),
    chapter('pub-expired', 'published', 'bob', { accessGrants: [grant({ type: 'all-authenticated' }, past)] }),
    chapter('pub-granted', 'published', 'bob', { accessGrants: [grant({ type: 'user', userId: 'alice' })] }),
    chapter('pub-group', 'published', 'bob', { accessGrants: [grant({ type: 'group', groupId: 'G' })] }),
    chapter('pub-mine', 'published', 'alice'),
    chapter('pub-other', 'published', 'bob', { accessGrants: [grant({ type: 'user', userId: 'bob' })] }),
  ]);
});
afterAll(async () => {
  await t.close();
});

describe('chapter lists', () => {
  const run = (filter: PendingFilter, principal = TEACHER, groups: string[] = ['G']) =>
    matched(t, 'f_chapters', readFilter(filter, principal, groups, new Date()));
  const everything = [
    'draft-edit',
    'draft-granted',
    'draft-mine',
    'draft-noowner',
    'draft-share',
    'pub-expired',
    'pub-granted',
    'pub-group',
    'pub-mine',
    'pub-other',
  ];
  const published = everything.filter((id) => id.startsWith('pub-'));
  const mine = ['draft-mine', 'pub-mine'];

  it('each condition', async () => {
    expect(await run(only('published'))).toEqual(published);
    expect(await run(only('draft'))).toEqual(everything.filter((id) => !published.includes(id)));
    expect(await run(only('owner'))).toEqual(mine);
    expect(await run(only('not-owner'))).toEqual(everything.filter((id) => !mine.includes(id)));
    expect(await run(only('access-grant'))).toEqual(['draft-granted', 'pub-granted', 'pub-group']);
    expect(await run(only('access-grant'), TEACHER, [])).toEqual(['draft-granted', 'pub-granted']);
    expect(await run(only('chapter-editor'))).toEqual(['draft-edit']);
    expect(await run(only('not-chapter-editor'))).toEqual(everything.filter((id) => id !== 'draft-edit'));
    expect(await run(only('published', 'access-grant'))).toEqual(['pub-granted', 'pub-group']);
    expect(await run(either(['owner'], ['chapter-editor']))).toEqual(['draft-edit', ...mine]);
    expect(await run(ALL)).toEqual(everything);
    expect(await run(NOTHING)).toEqual([]);
  });

  it('getChapter per roles', async () => {
    const of = (p: Principal) => run(pendingFilterFor(matrix, 'getChapter', p), p);
    expect(await of(STUDENT)).toEqual(['pub-granted', 'pub-group']);
    expect(await of(TEACHER)).toEqual(everything);
    expect(await of(ADMIN)).toEqual(everything.filter((id) => !mine.includes(id)));
    expect(await of(BOTH)).toEqual(everything);
  });

  it('the history and the chapters to repair per roles', async () => {
    const history = (p: Principal) => run(pendingFilterFor(matrix, 'getChapterVersion', p), p);
    expect(await history(STUDENT)).toEqual([]);
    expect(await history(TEACHER)).toEqual(['draft-edit', ...mine]);
    const issues = (p: Principal) => run(actionFilter(matrix, 'chapter.list-issues', p), p);
    expect(await issues(STUDENT)).toEqual([]);
    expect(await issues(TEACHER)).toEqual(mine);
    expect(await issues(ADMIN)).toEqual(everything);
  });
});

it('every condition the matrix puts on a list is one the module can express', async () => {
  for (const operation of ['getChapter', 'getChapterVersion', 'searchChapters', 'listChapters'])
    await expectExpressible(operation, (f, p) => readFilter(f, p, [], new Date()));
});

it('a condition the module does not know matches no document', async () => {
  expect(readFilter(only('no-such-condition'), TEACHER, [], new Date())).toBeNull();
  expect(readFilter(only('published', 'not-no-such-condition'), TEACHER, [], new Date())).toBeNull();
});
