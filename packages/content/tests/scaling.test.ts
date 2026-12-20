// The linear-cost gate itself (tests/scaling.ts). GitHub's Linux runners read thread CPU time in scheduler ticks
// (getrusage: 4–10 ms steps), so a single run of a few milliseconds often reads 0 ms. The first calibration took the
// fastest single run as the cost of one run, so a 0 made a batch of MAX_REPS runs and the svg "time is linear" test ran
// past its 120 s timeout on CI (PR #217, #223) while it took ~1.3 s on a laptop. These tests drive the gate with a fake
// coarse clock, so they are deterministic on any machine.
import { describe, expect, it } from 'vitest';
import { MAX_GROWTH_4N, MIN_BATCH_MS, measureScaling } from './scaling.js';

/** A fake CPU clock that only moves in `tickMs` steps, and linear or quadratic fake work that advances it. */
function fakeMachine(tickMs: number, costMs: (n: number) => number) {
  let spent = 0;
  return {
    clock: () => Math.floor(spent / tickMs) * tickMs,
    work: (n: number) => {
      spent += costMs(n);
    },
    spent: () => spent,
  };
}

describe('measureScaling with a coarse CPU clock (TS-08, svg.test flake on CI)', () => {
  it('a run shorter than one clock tick still gets a batch of about MIN_BATCH_MS, not MAX_REPS runs', () => {
    const machine = fakeMachine(10, (n) => n * 0.002); // 2 ms per run at n = 1000: reads as 0 ms
    const s = measureScaling(machine.work, 1000, 5, machine.clock);
    expect(s.reps).toBeLessThanOrEqual(64);
    // Batches of 30–60 ms of CPU: the whole measurement stays a few seconds of (fake) CPU, not minutes.
    expect(machine.spent()).toBeLessThan(10_000);
    expect(s.small).toBeGreaterThanOrEqual(MIN_BATCH_MS);
    expect(s.growth).toBeGreaterThan(3);
    expect(s.growth).toBeLessThan(MAX_GROWTH_4N);
  });

  it('quadratic work is still caught behind a coarse clock (growth near 16×)', () => {
    const machine = fakeMachine(10, (n) => (n * n) / 500_000); // 2 ms at n = 1000, 32 ms at 4n
    const s = measureScaling(machine.work, 1000, 5, machine.clock);
    expect(s.growth).toBeGreaterThan(MAX_GROWTH_4N);
  });

  it('a fine clock and slow work need one run per batch', () => {
    const machine = fakeMachine(0.001, (n) => n * 0.05); // 50 ms per run at n = 1000
    const s = measureScaling(machine.work, 1000, 3, machine.clock);
    expect(s.reps).toBe(1);
    expect(s.growth).toBeCloseTo(4, 1);
  });
});
