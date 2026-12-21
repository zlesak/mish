import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { MAX_FILTER_VALUES, queryValues } from '../../src/shared/query-values';

// SRC-021 (#253): a listing filter accepts one value or the parameter repeated (`creatorId=a&creatorId=b`, Express 5
// gives an array); the values are an OR, empty ones are no filter (SRC-012), at most MAX_FILTER_VALUES (else 400).
const schema = z.object({ creatorId: queryValues(z.string().max(64)) });
const parse = (raw: Record<string, unknown>) => schema.safeParse(raw);

describe('queryValues (SRC-021)', () => {
  it('SRC-021: one value and a repeated parameter both give the list of values', () => {
    expect(parse({ creatorId: 'alice' }).data).toEqual({ creatorId: ['alice'] });
    expect(parse({ creatorId: ['alice', 'dana'] }).data).toEqual({ creatorId: ['alice', 'dana'] });
  });

  it('SRC-021: duplicates count once; an absent parameter stays absent', () => {
    expect(parse({ creatorId: ['alice', 'alice', 'dana'] }).data).toEqual({ creatorId: ['alice', 'dana'] });
    expect(parse({}).data).toEqual({});
  });

  it('SRC-012: empty and blank values are no filter (not a filter for the empty id)', () => {
    expect(parse({ creatorId: '' }).data).toEqual({ creatorId: undefined });
    expect(parse({ creatorId: ['', '  ', 'dana'] }).data).toEqual({ creatorId: ['dana'] });
  });

  it(`SRC-021: at most ${MAX_FILTER_VALUES} values; one more is refused naming the parameter`, () => {
    const many = Array.from({ length: MAX_FILTER_VALUES + 1 }, (_, i) => `u-${i}`);
    expect(parse({ creatorId: many.slice(0, MAX_FILTER_VALUES) }).success).toBe(true);
    const refused = parse({ creatorId: many });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.path[0]).toBe('creatorId');
  });

  it('SRC-021: every value is checked by the item schema (an invalid one is refused, not dropped)', () => {
    expect(parse({ creatorId: ['alice', 'x'.repeat(65)] }).success).toBe(false);
    expect(parse({ creatorId: { nested: 'object' } }).success).toBe(false);
  });
});
