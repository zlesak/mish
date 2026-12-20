import { describe, expect, it } from 'vitest';
import { isSearchable, studentQueryLength } from '../src/student-search';

describe('student search query (R61, AUTH-026)', () => {
  it('counts characters after trimming and without combining marks', () => {
    expect(studentQueryLength('  ba ')).toBe(2);
    expect(studentQueryLength('bar')).toBe(3);
    expect(studentQueryLength('b́́́')).toBe(1);
    expect(studentQueryLength('báá')).toBe(3);
  });
  it('is searchable from 3 characters', () => {
    expect(isSearchable('ba')).toBe(false);
    expect(isSearchable(' bar ')).toBe(true);
  });
});
