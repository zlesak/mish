// LearningRateLimit on its own (AN-043, S5; DEVCR-AN-7 MAJOR-1): the sweep that bounds memory under a flood of users
// must remove expired windows only, so a user at the limit stays refused however many others send.
import { describe, expect, it } from 'vitest';
import { LearningRateLimit, SWEEP_ABOVE, eventCount } from '../../../../src/modules/analytics/ingest/rate-limit';

function limiter() {
  const clock = { now: 0 };
  const limit = new LearningRateLimit({ perUser: 120, perProcess: 1_000_000, windowMs: 60_000, now: () => clock.now });
  return { limit, clock };
}

describe('LearningRateLimit (AN-043)', () => {
  it('MAJOR-1: past 1 000 tracked users the sweep keeps live windows – a user at 120 is still refused', () => {
    const { limit, clock } = limiter();
    expect(limit.take('full', 120)).toBeNull();
    clock.now = 1_000;
    for (let i = 0; i < SWEEP_ABOVE; i++) expect(limit.take(`u-${i}`, 1)).toBeNull();
    expect(limit.trackedUsers).toBe(SWEEP_ABOVE + 1);
    // The next takes run the sweep (more than 1 000 users): nothing has expired, nothing may go.
    clock.now = 30_000;
    expect(limit.take('one-more', 1)).toBeNull();
    expect(limit.trackedUsers).toBe(SWEEP_ABOVE + 2);
    expect(limit.take('full', 1)).toBe(30);
    expect(limit.take('u-0', 120)).toBe(31);
  });

  it('MAJOR-1: windows that ended are swept (bounded memory) and their users start again from 0', () => {
    const { limit, clock } = limiter();
    for (let i = 0; i <= SWEEP_ABOVE; i++) limit.take(`u-${i}`, 120);
    clock.now = 59_999;
    limit.take('late', 1);
    expect(limit.trackedUsers).toBe(SWEEP_ABOVE + 2);
    clock.now = 60_000;
    limit.take('new', 1);
    // Every window but `late`'s (started at 59 999) and `new`'s has ended and is gone.
    expect(limit.trackedUsers).toBe(2);
    expect(limit.take('u-0', 120)).toBeNull();
  });

  it('a batch that does not fit is refused whole and counts nothing; the process budget applies to everyone', () => {
    const clock = { now: 0 };
    const limit = new LearningRateLimit({ perUser: 120, perProcess: 150, windowMs: 60_000, now: () => clock.now });
    expect(limit.take('a', 100)).toBeNull();
    expect(limit.take('a', 21)).toBe(60);
    expect(limit.take('a', 20)).toBeNull();
    expect(limit.take('b', 31)).toBe(60);
    expect(limit.take('b', 30)).toBeNull();
  });

  it('eventCount: the events length capped at the maximum, 1 for anything else', () => {
    expect(eventCount({ events: new Array(50) }, 20)).toBe(20);
    expect(eventCount({ events: [] }, 20)).toBe(1);
    expect(eventCount('junk', 20)).toBe(1);
    expect(eventCount(null, 20)).toBe(1);
  });
});
