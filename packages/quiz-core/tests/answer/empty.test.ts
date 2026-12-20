import { describe, expect, it } from 'vitest';
import { isEmptyAnswer } from '../../src/index.js';

describe('isEmptyAnswer (ASM-023, ASM-052 rewritten by #250)', () => {
  it('ASM-052: no ticked option of a multiple choice is empty; one ticked is not', () => {
    expect(isEmptyAnswer({ type: 'MULTIPLE_CHOICE', itemIds: [] })).toBe(true);
    expect(isEmptyAnswer({ type: 'MULTIPLE_CHOICE', itemIds: ['m1'] })).toBe(false);
  });

  it('ASM-052: an empty or whitespace-only open answer is empty; any other character is not', () => {
    expect(isEmptyAnswer({ type: 'OPEN_TEXT', text: '' })).toBe(true);
    expect(isEmptyAnswer({ type: 'OPEN_TEXT', text: ' \t\n  ' })).toBe(true);
    expect(isEmptyAnswer({ type: 'OPEN_TEXT', text: ' a ' })).toBe(false);
    expect(isEmptyAnswer({ type: 'OPEN_TEXT', text: '0' })).toBe(false);
  });

  it('ASM-052: an ordering without any item and a matching without any pair are empty; a partial one is not (ASM-026, ASM-032)', () => {
    expect(isEmptyAnswer({ type: 'ORDERING', order: [] })).toBe(true);
    expect(isEmptyAnswer({ type: 'ORDERING', order: ['o2'] })).toBe(false);
    expect(isEmptyAnswer({ type: 'MATCHING', matches: {} })).toBe(true);
    expect(isEmptyAnswer({ type: 'MATCHING', matches: { l1: 'r2' } })).toBe(false);
  });

  it('ASM-052: a single choice and a texture click always carry a choice (no null value exists)', () => {
    expect(isEmptyAnswer({ type: 'SINGLE_CHOICE', itemId: 's1' })).toBe(false);
    expect(isEmptyAnswer({ type: 'TEXTURE_CLICK', letter: 'A' })).toBe(false);
  });
});
