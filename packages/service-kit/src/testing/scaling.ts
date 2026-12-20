// Timing in tests that does not depend on the load of the machine (TS-08, #497). On CI, `main` runs the whole suite in
// parallel on one runner: wall-clock time there was ~25× the local time (an overview request took 48 ms locally and
// 1244 ms on CI), because it counts the time a thread waits for a core. CPU time of this thread does not, so a budget
// in CPU time holds under load, and a growth ratio n → 4n in CPU time catches a quadratic step on any machine.
// The same gate as packages/content/src/test/scaling.ts (that package does not depend on the service kit).

/** CPU time of this thread in ms (Node ≥ 23.9: process.threadCpuUsage; else the whole process). */
export const threadCpuMs = (): number => {
  const usage = process.threadCpuUsage?.() ?? process.cpuUsage();
  return (usage.user + usage.system) / 1000;
};

/** CPU ms this thread spent in `work` (also while awaiting it); I/O and the wait for a core are not counted. */
export async function cpuMsOf<T>(work: () => Promise<T>): Promise<{ value: T; cpuMs: number }> {
  const start = threadCpuMs();
  const value = await work();
  return { value, cpuMs: threadCpuMs() - start };
}

/** Linear growth from n to 4n stays below this; quadratic growth (16×) does not (see packages/content). */
export const MAX_GROWTH_4N = 7;

/** A timed batch lasts at least this long at size n, so the ratio never rests on a clock tick or one GC pause. */
export const MIN_BATCH_MS = 30;
const MAX_REPS = 2_000;

export interface Scaling {
  /** CPU ms of one batch of `reps` runs of `work(n)` (fastest batch). */
  small: number;
  /** CPU ms of one batch of `reps` runs of `work(4n)` (fastest batch). */
  large: number;
  growth: number;
  /** How many times `work` ran inside one timed batch (the same at both sizes). */
  reps: number;
}

const batch = (work: () => unknown, reps: number, clock: () => number): number => {
  const start = clock();
  for (let i = 0; i < reps; i += 1) work();
  return clock() - start;
};

/**
 * Fastest of `runs` timed batches of `work(n)` and of `work(4n)`, interleaved, in CPU time of this thread. Each batch
 * repeats the work `reps` times (the same count at both sizes, so the ratio is unchanged), with `reps` doubled until
 * a batch at size n takes at least MIN_BATCH_MS. Warmed up first (JIT) at both sizes. `work` must be synchronous.
 */
export function measureScaling(
  work: (n: number) => unknown,
  n: number,
  runs = 5,
  clock: () => number = threadCpuMs,
): Scaling {
  for (let i = 0; i < 3; i += 1) {
    work(n);
    work(4 * n);
  }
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
