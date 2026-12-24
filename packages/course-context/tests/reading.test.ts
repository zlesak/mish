import { describe, expect, it } from 'vitest';
import { readingState } from '../src/reading';

describe('the state of a chapter by the reader’s own progress (#663, #669)', () => {
  it('not started, reading, read; a chapter with nothing to read is never "read 0 of 0"', () => {
    expect(readingState(undefined)).toBe('not-started');
    expect(readingState({ read: 0, total: 3 })).toBe('reading');
    expect(readingState({ read: 2, total: 3 })).toBe('reading');
    expect(readingState({ read: 3, total: 3 })).toBe('read');
    expect(readingState({ read: 0, total: 0 })).toBe('not-started');
  });
});
