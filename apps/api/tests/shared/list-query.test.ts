import { describe, expect, it } from 'vitest';
import { dateRange, listSort } from '../../src/shared/list-query';

const from = '2026-01-01T00:00:00.000Z';
const to = '2026-02-01T00:00:00.000Z';

describe('dateRange', () => {
  it.each([
    ['both ends', from, to, { $gte: new Date(from), $lte: new Date(to) }],
    ['only the start', from, undefined, { $gte: new Date(from) }],
    ['only the end', undefined, to, { $lte: new Date(to) }],
    ['neither', undefined, undefined, undefined],
  ])('with %s', (_name, start, end, expected) => {
    expect(dateRange(start, end)).toStrictEqual(expected);
  });
});

describe('listSort', () => {
  it.each([
    ['name', 'asc', { nameKey: 1, _id: 1 }],
    ['creatorName', 'desc', { creatorNameKey: -1, _id: -1 }],
    ['userName', 'asc', { userNameKey: 1, _id: 1 }],
    ['created', 'desc', { created: -1, _id: -1 }],
    ['last.percentage', 'asc', { 'last.percentage': 1, _id: 1 }],
  ] as const)('%s %s', (sortBy, sortDir, expected) => {
    const sort = listSort({ sortBy, sortDir });
    expect(sort).toStrictEqual(expected);
    // Mongo sorts by the keys in their order: the id only breaks a tie.
    expect(Object.keys(sort)).toEqual(Object.keys(expected));
  });
});
