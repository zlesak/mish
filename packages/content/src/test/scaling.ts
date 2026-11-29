// Linear-cost gate that does not depend on the speed or the load of the machine (CI run 46212192039: everything ran
// ~20× slower than locally under turbo's parallel tests, so an absolute bound in milliseconds failed linear code).
// The work is measured at size n and 4n; linear code stays near 4×, quadratic code near 16×. Measured as CPU time of
// this thread, not wall-clock: under contention wall-clock includes the time the thread waits for a core (a run
// with 24 busy loops on 12 cores showed a false 18× for linear code), CPU time does not. Each size is measured
// several times, interleaved, and the fastest run counts.

/**
 * Linear growth from n to 4n stays below this; quadratic growth (16×) does not. Measured (CPU time, fastest of 3–5):
 * 3.9–4.7× idle, 3.9–5.2× with 24 busy loops on 12 cores (where wall-clock showed false 10–16×); the quadratic tree
 * builder of round 1 gave ~15–16×. 7 keeps a margin on both sides.
 */
export const MAX_GROWTH_4N = 7;

export interface Scaling {
  small: number;
  large: number;
  growth: number;
}

/** CPU time of this thread in ms (Node ≥ 23.9: process.threadCpuUsage; else the whole process). */
const cpuMs = (): number => {
  const usage = process.threadCpuUsage?.() ?? process.cpuUsage();
  return (usage.user + usage.system) / 1000;
};

const timed = (work: () => unknown): number => {
  const start = cpuMs();
  work();
  return cpuMs() - start;
};

/** Fastest of `runs` timings of `work(n)` and `work(4n)`, after one warm-up of each (JIT). */
export function measureScaling(work: (n: number) => unknown, n: number, runs = 3): Scaling {
  work(n);
  work(4 * n);
  let small = Infinity;
  let large = Infinity;
  for (let i = 0; i < runs; i += 1) {
    small = Math.min(
      small,
      timed(() => work(n)),
    );
    large = Math.min(
      large,
      timed(() => work(4 * n)),
    );
  }
  // A sub-millisecond base would make the ratio noise; the sizes in the tests keep it at several milliseconds.
  return { small, large, growth: large / Math.max(small, 0.5) };
}

export const describeScaling = (label: string, n: number, s: Scaling) =>
  `${label}: n=${n} ${s.small.toFixed(1)} ms CPU, 4n ${s.large.toFixed(1)} ms CPU, growth ${s.growth.toFixed(2)}×`;
