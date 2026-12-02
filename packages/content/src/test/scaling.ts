// Linear-cost gate that does not depend on the speed or the load of the machine (CI run 46212192039: everything ran
// ~20× slower than locally under turbo's parallel tests, so an absolute bound in milliseconds failed linear code).
// The work is measured at size n and 4n; linear code stays near 4×, quadratic code near 16×. Measured as CPU time of
// this thread, not wall-clock: under contention wall-clock includes the time the thread waits for a core (a run
// with 24 busy loops on 12 cores showed a false 18× for linear code), CPU time does not. Each size is measured
// several times, interleaved, and the fastest run counts. Every timed batch repeats the work until it takes
// MIN_BATCH_MS of CPU (see measureScaling), so the ratio never rests on sub-millisecond measurements.

/**
 * Linear growth from n to 4n stays below this; quadratic growth (16×) does not. Measured (CPU time, fastest of 3–5):
 * 3.9–4.7× idle, 3.9–5.2× with 24 busy loops on 12 cores (where wall-clock showed false 10–16×); the quadratic tree
 * builder of round 1 gave ~15–16×. 7 keeps a margin on both sides.
 */
export const MAX_GROWTH_4N = 7;

export interface Scaling {
  /** CPU ms of one batch of `reps` runs of `work(n)` (fastest batch). */
  small: number;
  /** CPU ms of one batch of `reps` runs of `work(4n)` (fastest batch). */
  large: number;
  growth: number;
  /** How many times `work` ran inside one timed batch (the same at both sizes). */
  reps: number;
}

/**
 * A timed batch lasts at least this long at size n. Below that, the clock tick and one GC or JIT hiccup dominate the
 * ratio (CI run on GitHub's 2-core runners: 0.9 ms vs 6.8 ms gave a false 7.4× for linear code).
 */
export const MIN_BATCH_MS = 30;
const MAX_REPS = 2_000;

/** CPU time of this thread in ms (Node ≥ 23.9: process.threadCpuUsage; else the whole process). */
const cpuMs = (): number => {
  const usage = process.threadCpuUsage?.() ?? process.cpuUsage();
  return (usage.user + usage.system) / 1000;
};

const batch = (work: () => unknown, reps: number, clock: () => number): number => {
  const start = clock();
  for (let i = 0; i < reps; i += 1) work();
  return clock() - start;
};

/**
 * Fastest of `runs` timed batches of `work(n)` and of `work(4n)`, interleaved. Each batch repeats the work `reps` times
 * (same count at both sizes, so the ratio is unchanged) with `reps` chosen so that a batch at size n takes at least
 * MIN_BATCH_MS of CPU, however fast the machine is. Warmed up first (JIT) at both sizes.
 */
export function measureScaling(
  work: (n: number) => unknown,
  n: number,
  runs = 5,
  clock: () => number = cpuMs,
): Scaling {
  for (let i = 0; i < 3; i += 1) {
    work(n);
    work(4 * n);
  }
  // Calibration (V11-11): double the batch until one batch reads at least MIN_BATCH_MS of CPU. A single run is never
  // timed on its own: GitHub's Linux runners read thread CPU time in scheduler ticks (4–10 ms), so a run of a few ms
  // read 0 and the old "fastest single run" calibration made batches of MAX_REPS runs – minutes of CPU, past the 120 s
  // test timeout (svg.test, PR #217/#223). A batch of ≥ MIN_BATCH_MS spans several ticks, so the reading is real.
  let reps = 1;
  while (reps < MAX_REPS && batch(() => work(n), reps, clock) < MIN_BATCH_MS) reps = Math.min(MAX_REPS, reps * 2);
  let small = Infinity;
  let large = Infinity;
  for (let i = 0; i < runs; i += 1) {
    small = Math.min(
      small,
      batch(() => work(n), reps, clock),
    );
    large = Math.min(
      large,
      batch(() => work(4 * n), reps, clock),
    );
  }
  return { small, large, growth: large / Math.max(small, 1), reps };
}

export const describeScaling = (label: string, n: number, s: Scaling) =>
  `${label}: n=${n} ×${s.reps} ${s.small.toFixed(1)} ms CPU, 4n ${s.large.toFixed(1)} ms CPU, growth ${s.growth.toFixed(2)}×`;

/**
 * An absolute wall-clock bound scaled for CI (TS-08), the same factor as `ciMs` of `@mish/service-kit/testing`
 * (this package does not depend on the service kit). Only for hang guards far above the expected time.
 */
export const ciMs = (ms: number): number => ms * (process.env['CI'] ? 3 : 1);
