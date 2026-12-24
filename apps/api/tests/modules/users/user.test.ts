// The client (packages/access) asks only for what the server accepts (a shorter query is a 400): both count the same.
// The client's module is imported by path at run time, so the API does not depend on the package.
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { studentQuerySchema } from '../../../src/modules/users/user';

let isSearchable: (query: string) => boolean;

beforeAll(async () => {
  const file = path.join(__dirname, '../../../../../packages/access/src/student-query.ts');
  ({ isSearchable } = (await import(/* @vite-ignore */ file)) as { isSearchable: typeof isSearchable });
});

// The same cases as the client's test (packages/access/tests/student-search.test.ts).
const CASES: readonly [string, number][] = [
  ['Li\u200E', 2],
  ['\u2067Li\u2069', 2],
  ['ab\u200B', 2],
  ['a\u00AD\u034F\uFEFFb', 2],
  ['a  b', 3],
  ['a \t\u00A0 b', 3],
  ['a \u200E b', 3],
  [' \u200E ab \u200E ', 2],
  ['\u200BLi Na\u200B', 5],
  ['bar', 3],
  ['b\u0301\u0301\u0301', 1],
  ['İab', 3],
];

describe('searchStudents: the shortest query (AUTH-026)', () => {
  it.each(CASES)('%j (%i characters): the server and the client agree', (query, length) => {
    expect(studentQuerySchema.safeParse({ q: query }).success).toBe(length >= 3);
    expect(isSearchable(query)).toBe(length >= 3);
  });
});
