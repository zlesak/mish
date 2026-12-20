// The backdating of the docs dataset (#488) writes into a stack's database: its bounds and its "last day only" filter
// are the safety of that write, so the script is run here against a fake `db` that records what it was asked to do.
import { describe, expect, it } from 'vitest';
import { BACKDATE_MAX_DAYS, backdateLearnersScript } from './stack-db.ts';

const PSEUDONYM_A = 'AAAAAAAAAAAAAAAAAAAAAA';
const PSEUDONYM_B = 'bbbbbbbbbbbbbbbbbbbbb_';

/** Runs the mongosh script as mongosh would (a function body whose `return` is the value) with a recording `db`. */
function run(script: string) {
  const calls: { filter: Record<string, unknown>; update: unknown }[] = [];
  const db = {
    analytics_statements: {
      updateMany: (filter: Record<string, unknown>, update: unknown) => {
        calls.push({ filter, update });
        return { modifiedCount: 2 };
      },
    },
  };
  const value = new Function('db', script)(db) as number;
  return { value, calls };
}

describe('backdateLearnersScript', () => {
  it('moves each learner by their own days, only records stored in the last day', () => {
    const before = Date.now();
    const { value, calls } = run(
      backdateLearnersScript([
        { pseudonym: PSEUDONYM_A, days: 2 },
        { pseudonym: PSEUDONYM_B, days: 9 },
      ]),
    );
    expect(value).toBe(4);
    expect(calls.map((c) => c.filter['k'])).toEqual([PSEUDONYM_A, PSEUDONYM_B]);
    for (const { filter } of calls) {
      // Exactly the learner and the window: nothing else in the filter could widen it.
      expect(Object.keys(filter).sort()).toEqual(['k', 'stored']);
      const stored = filter['stored'] as Record<string, unknown>;
      expect(Object.keys(stored)).toEqual(['$gte']);
      const since = (stored['$gte'] as Date).getTime();
      expect(since).toBeGreaterThanOrEqual(before - 86_400_000);
      expect(since).toBeLessThanOrEqual(Date.now() - 86_400_000);
    }
    expect(JSON.stringify(calls[1]!.update)).toContain('"amount":9');
  });

  it(`refuses days outside 1..${BACKDATE_MAX_DAYS} and anything but a pseudonym, before any script exists`, () => {
    expect(BACKDATE_MAX_DAYS).toBe(30);
    for (const days of [0, -1, 1.5, 31, 3000, Number.NaN])
      expect(() => backdateLearnersScript([{ pseudonym: PSEUDONYM_A, days }]), String(days)).toThrow(/bad backdate/);
    expect(() => backdateLearnersScript([{ pseudonym: PSEUDONYM_A, days: 30 }])).not.toThrow();
    for (const pseudonym of ['short', `${PSEUDONYM_A}x`, "AAAAAAAAAAAAAAAAAAAA'}", ''])
      expect(() => backdateLearnersScript([{ pseudonym, days: 2 }]), pseudonym).toThrow(/bad backdate/);
    // One bad learner stops the whole batch.
    expect(() =>
      backdateLearnersScript([
        { pseudonym: PSEUDONYM_A, days: 2 },
        { pseudonym: PSEUDONYM_B, days: 31 },
      ]),
    ).toThrow(/bad backdate/);
  });
});
