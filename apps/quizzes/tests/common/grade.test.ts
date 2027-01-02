import { describe, expect, it } from 'vitest';
import { gradeTone } from '../../src/common/grade';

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
