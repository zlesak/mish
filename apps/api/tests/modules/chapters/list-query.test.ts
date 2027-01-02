// The filter of listChapters as a plain function: one row per parameter, no database.
import { describe, expect, it } from 'vitest';
import { listQuerySchema } from '../../../src/modules/chapters/chapter';
import { chapterFilter, type ChapterFilterFacts } from '../../../src/modules/chapters/list-query';

const access = { state: 'published' as const };
const from = '2027-01-01T00:00:00Z';
const to = '2027-01-02T00:00:00Z';

type Facts = Partial<Omit<ChapterFilterFacts, 'access'>>;
const cases: readonly [string, Record<string, unknown>, Facts, object[]][] = [
  ['nothing asked', {}, {}, []],
  ['own and shared', {}, { sharedWith: 'u1' }, [{ $or: [{ ownerId: 'u1' }, { 'collaborators.userId': 'u1' }] }]],
  ['name, folded and literal', { name: 'Čelo.' }, {}, [{ nameKey: { $regex: 'celo\\.' } }]],
  ['a name with nothing to search for', { name: '   ' }, {}, []],
  [
    'searchText: the name or the indexed text',
    { searchText: ' Mozek ' },
    { textIds: ['c1'] },
    [{ $or: [{ nameKey: { $regex: 'mozek' } }, { _id: { $in: ['c1'] } }] }],
  ],
  ['searchText the index was not asked about', { searchText: '  ' }, {}, []],
  ['authors', { creatorId: ['a', 'b'] }, {}, [{ creatorId: { $in: ['a', 'b'] } }]],
  ["author's name", { creatorName: 'Šárka' }, {}, [{ creatorNameKey: { $regex: 'sarka' } }]],
  ['owner and state', { ownerId: ['o'], state: 'draft' }, {}, [{ ownerId: { $in: ['o'] } }, { state: 'draft' }]],
  ['models', { modelId: ['m1'] }, {}, [{ modelIds: { $in: ['m1'] } }]],
  ['with issues', { hasIssues: 'true' }, {}, [{ issueCount: { $gt: 0 } }]],
  ['hasIssues=false is the plain list', { hasIssues: 'false' }, {}, []],
  ['models by name', {}, { namedModelIds: ['m2'] }, [{ modelIds: { $in: ['m2'] } }]],
  [
    'dates',
    { createdFrom: from, updatedTo: to },
    {},
    [{ created: { $gte: new Date(from) } }, { updated: { $lte: new Date(to) } }],
  ],
];

describe('chapterFilter', () => {
  it.each(cases)('%s', (_name, query, facts, conditions) => {
    const where = chapterFilter(listQuerySchema.parse(query), { access, ...facts });
    expect(where).toStrictEqual(conditions.length === 0 ? access : { $and: [access, ...conditions] });
  });

  it('keeps the order of the conditions', () => {
    const query = listQuerySchema.parse({
      name: 'n',
      searchText: 's',
      creatorId: 'a',
      creatorName: 'c',
      ownerId: ['o'],
      state: 'draft',
      modelId: 'm',
      hasIssues: 'true',
      createdFrom: from,
      updatedFrom: from,
    });
    const where = chapterFilter(query, { access, sharedWith: 'u', textIds: [], namedModelIds: ['x'] });
    expect((where.$and ?? []).map((c) => Object.keys(c)[0])).toEqual(
      'state $or nameKey $or creatorId creatorNameKey ownerId state modelIds issueCount modelIds created updated'.split(
        ' ',
      ),
    );
  });
});
