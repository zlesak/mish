import { describe, expect, it } from 'vitest';
import { gradeOf } from './grade';

describe('verbal grade', () => {
  it('ASM-045: >= 90 % excellent, >= 75 % good, >= 60 % passed, otherwise try again', () => {
    expect(gradeOf(90)).toBe('excellent');
    expect(gradeOf(100)).toBe('excellent');
    expect(gradeOf(89.99)).toBe('good');
    expect(gradeOf(80)).toBe('good');
    expect(gradeOf(75)).toBe('good');
    expect(gradeOf(74.99)).toBe('passed');
    expect(gradeOf(65)).toBe('passed');
    expect(gradeOf(60)).toBe('passed');
    expect(gradeOf(59.99)).toBe('failed');
    expect(gradeOf(50)).toBe('failed');
    expect(gradeOf(0)).toBe('failed');
  });
});
