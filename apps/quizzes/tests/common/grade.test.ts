import { describe, expect, it } from 'vitest';
import { gradeTone, gradeOf } from '../../src/common/grade';

describe('verbal grade of a result', () => {
  it('ASM-045: 90 and more is excellent, 75 good, 60 passed, below that failed (the bounds belong to the higher grade)', () => {
    expect(gradeOf(100)).toBe('excellent');
    expect(gradeOf(90)).toBe('excellent');
    expect(gradeOf(89.99)).toBe('good');
    expect(gradeOf(80)).toBe('good');
    expect(gradeOf(75)).toBe('good');
    expect(gradeOf(74.99)).toBe('passed');
    expect(gradeOf(60)).toBe('passed');
    expect(gradeOf(59.99)).toBe('failed');
    expect(gradeOf(0)).toBe('failed');
  });
});

describe('the tone of a grade (#1000)', () => {
  it('a passed quiz is green like a good one, a failed one red', () => {
    expect([gradeTone.passed, gradeTone.good, gradeTone.excellent, gradeTone.failed]).toEqual([
      'success',
      'success',
      'success',
      'danger',
    ]);
  });
});
