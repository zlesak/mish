// The filter of listQuizResults as a plain function: one row per parameter, no database.
import { describe, expect, it } from 'vitest';
import { resultsFilter } from '../../../src/modules/assessment/list-query';
import { resultListQuerySchema } from '../../../src/modules/assessment/results.service';

const access = { userId: 'me' };
const from = '2027-01-01T00:00:00Z';
const to = '2027-01-02T00:00:00Z';

const cases: readonly [string, Record<string, unknown>, string[] | undefined, object[]][] = [
  ['nothing asked', {}, undefined, []],
  [
    'quizzes, chapters, users',
    { quizId: ['q1', 'q2'], chapterId: 'c1', userId: 'u1' },
    undefined,
    [{ quizId: { $in: ['q1', 'q2'] } }, { chapterId: { $in: ['c1'] } }, { userId: { $in: ['u1'] } }],
  ],
  [
    'students of a group only narrow, also when there are none',
    { userId: 'u1' },
    [],
    [{ userId: { $in: ['u1'] } }, { userId: { $in: [] } }],
  ],
  ["students' attempts only", { learnersOnly: 'true' }, undefined, [{ learner: true }]],
  ['name, folded and literal', { name: 'Čelo.' }, undefined, [{ nameKey: { $regex: 'celo\\.' } }]],
  ['a name with nothing to search for', { name: ' ' }, undefined, []],
  [
    'dates',
    { createdFrom: from, createdTo: to },
    undefined,
    [{ created: { $gte: new Date(from), $lte: new Date(to) } }],
  ],
];

describe('resultsFilter', () => {
  it.each(cases)('%s', (_name, query, students, conditions) => {
    expect(resultsFilter(resultListQuerySchema.parse(query), access, students)).toStrictEqual(
      conditions.length === 0 ? access : { $and: [access, ...conditions] },
    );
  });
});
