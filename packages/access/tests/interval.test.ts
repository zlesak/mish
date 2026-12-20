import { describe, expect, it } from 'vitest';
import { intervalToUtc } from '../src/interval';

describe('the interval of a grant (CRS-016…019: the page decides nothing, the server does)', () => {
  it('turns days into UTC instants, inclusive on both ends, and refuses "Do" before "Od"', () => {
    expect(intervalToUtc('', '')).toEqual({ ok: true, validFrom: null, validTo: null });
    const both = intervalToUtc('2026-12-01', '2026-12-01');
    expect(both.ok).toBe(true);
    if (both.ok && both.validFrom && both.validTo)
      expect(new Date(both.validTo).getTime()).toBeGreaterThan(new Date(both.validFrom).getTime());
    expect(intervalToUtc('2026-12-05', '2026-12-01')).toEqual({ ok: false, reason: 'order' });
    expect(intervalToUtc('2026-13-45', '')).toEqual({ ok: false, reason: 'invalid' });
  });
});
