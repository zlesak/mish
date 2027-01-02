import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import type { MongoClient } from 'mongodb';
import { loadMatrix, type Principal } from '@mish/service-kit';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { actionFilter } from '../../../src/shared/action-filter';
import { readableChapterFilter } from '../../../src/modules/chapters/access';
import { listQuerySchema, type ChapterDocument } from '../../../src/modules/chapters/chapter';
import { ChapterListing } from '../../../src/modules/chapters/chapter-listing';
import type { ModelsPublicApi } from '../../../src/modules/models';

// What the HTTP tests of listChapters do not pin: the date ranges, and when the caller's groups are read.

const at = (day: number) => new Date(Date.UTC(2026, 0, day));
const admin: Principal = { sub: 'carol', roles: new Set(['admin']) };
const student: Principal = { sub: 'bart', roles: new Set(['student']) };
const groupIdsOf = vi.fn(async () => []);
const matrix = loadMatrix();

let t: TestDatabase;
let listing: ChapterListing;
beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  // Created on the 1st, 2nd and 3rd, updated on the 11th, 12th and 13th.
  await t.db.collection<ChapterDocument>('chapters').insertMany(
    [1, 2, 3].map(
      (day) =>
        ({
          _id: `c${day}`,
          name: `c${day}`,
          nameKey: `c${day}`,
          mainModelId: 'm',
          modelIds: ['m'],
          accessGrants: [],
          created: at(day),
          updated: at(day + 10),
        }) as unknown as ChapterDocument,
    ),
  );
  listing = new ChapterListing(
    { db: () => t.db } as unknown as MongoClient,
    { getPictureIds: async () => new Map() } as unknown as ModelsPublicApi,
    { matchChapterIds: async () => [] },
    {
      groupIdsOf,
      grantableGroup: async () => null,
      grantedGroups: async () => new Map(),
      visibleGroupIds: async () => new Set(),
      countLosing: async () => ({ students: 0, perKey: new Map() }),
      courseNames: async () => new Map(),
    },
  );
});
afterAll(async () => t.close());

const list = (query: Record<string, string>, principal = admin) =>
  listing.list(
    listQuerySchema.parse({ sortBy: 'name', sortDir: 'asc', ...query }),
    readableChapterFilter(matrix, principal),
    principal,
  );

describe('ChapterListing', () => {
  it.each([
    ['createdFrom', 2, ['c2', 'c3']],
    ['createdTo', 2, ['c1', 'c2']],
    ['updatedFrom', 12, ['c2', 'c3']],
    ['updatedTo', 12, ['c1', 'c2']],
  ])('%s alone includes its bound, in the rows and in the total', async (parameter, day, ids) => {
    const res = await list({ [parameter]: at(day).toISOString() });
    expect([res.elements.map((e) => e.id), res.total]).toEqual([ids, ids.length]);
  });

  it.each([
    ['created', 2],
    ['updated', 12],
  ])('%sFrom and %sTo apply together', async (field, day) => {
    const bound = at(day).toISOString();
    const res = await list({ [`${field}From`]: bound, [`${field}To`]: bound });
    expect(res.elements.map((e) => e.id)).toEqual(['c2']);
  });

  it('reads the caller’s groups only when the access filter can depend on them', async () => {
    groupIdsOf.mockClear();
    // The list of chapters to repair is decided by chapter.list-issues, which knows no grants.
    const repair = listQuerySchema.parse({ hasIssues: 'true' });
    await listing.list(repair, actionFilter(matrix, 'chapter.list-issues', admin), admin);
    expect(groupIdsOf).not.toHaveBeenCalled();
    await list({}, student);
    expect(groupIdsOf).toHaveBeenCalledExactlyOnceWith('bart');
  });
});
