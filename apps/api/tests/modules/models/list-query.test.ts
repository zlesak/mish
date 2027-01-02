// The filter of listModels as a plain function: one row per parameter, no database.
import { describe, expect, it } from 'vitest';
import { modelFilter } from '../../../src/modules/models/list-query';
import { IN_USE, listQuerySchema, NOT_IN_USE } from '../../../src/modules/models/model';

const access = { state: 'published' as const };
const from = '2027-01-01T00:00:00Z';
const to = '2027-01-02T00:00:00Z';

const cases: readonly [string, Record<string, unknown>, boolean, object[]][] = [
  ['nothing asked', {}, true, []],
  [
    'name and searchText both apply, folded and literal',
    { name: 'Čelo.', searchText: 'Kost' },
    true,
    [{ nameKey: { $regex: 'celo\\.' } }, { nameKey: { $regex: 'kost' } }],
  ],
  ['texts with nothing to search for', { name: ' ', searchText: '', creatorName: ' ' }, true, []],
  [
    'state before authors, then the owner',
    { state: 'draft', creatorId: ['a'], creatorName: 'Šárka', ownerId: ['o'] },
    true,
    [
      { state: 'draft' },
      { creatorId: { $in: ['a'] } },
      { creatorNameKey: { $regex: 'sarka' } },
      { ownerId: { $in: ['o'] } },
    ],
  ],
  [
    'dates',
    { createdTo: to, updatedFrom: from },
    true,
    [{ created: { $lte: new Date(to) } }, { updated: { $gte: new Date(from) } }],
  ],
  ['used', { inUse: 'true' }, true, [IN_USE]],
  ['unused', { inUse: 'false' }, true, [NOT_IN_USE]],
  ['usage from who may not read it is ignored', { inUse: 'true' }, false, []],
];

describe('modelFilter', () => {
  it.each(cases)('%s', (_name, query, seesUsage, conditions) => {
    expect(modelFilter(listQuerySchema.parse(query), access, seesUsage)).toStrictEqual({
      $and: [access, ...conditions],
    });
  });
});
