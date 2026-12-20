import { describe, expect, it } from 'vitest';
import { discriminationLevel } from '../../src/overview/quality';

describe('discriminationLevel', () => {
  it.each([
    [1, 'good'],
    [0.3, 'good'],
    [0.29, 'fair'],
    [0.2, 'fair'],
    [0.19, 'weak'],
    [0, 'weak'],
    [-0.01, 'negative'],
    [-1, 'negative'],
  ])('%s is %s', (value, level) => {
    expect(discriminationLevel(value)).toBe(level);
  });
});
