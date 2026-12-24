import { describe, expect, it } from 'vitest';
import { isSearchable, studentQueryLength } from '../src/student-search';

describe('student search query (R61, AUTH-026)', () => {
  it('counts characters after trimming and without combining marks', () => {
    expect(studentQueryLength('  ba ')).toBe(2);
    expect(studentQueryLength('bar')).toBe(3);
    expect(studentQueryLength('b́́́')).toBe(1);
    expect(studentQueryLength('báá')).toBe(3);
  });
  // The same cases as the server rule's test (apps/api/tests/modules/users/user.test.ts).
  it.each([
    ['Li\u200E', 2],
    ['\u2067Li\u2069', 2],
    ['ab\u200B', 2],
    ['a\u00AD\u034F\uFEFFb', 2],
    ['a  b', 3],
    ['a \t\u00A0 b', 3],
    ['a \u200E b', 3],
    [' \u200E ab \u200E ', 2],
    ['\u200BLi Na\u200B', 5],
  ])('counts %j as %i: no invisible characters, a run of spaces as one', (query, length) => {
    expect(studentQueryLength(query)).toBe(length);
    expect(isSearchable(query)).toBe(length >= 3);
  });
  it('is searchable from 3 characters', () => {
    expect(isSearchable('ba')).toBe(false);
    expect(isSearchable(' bar ')).toBe(true);
  });
});
