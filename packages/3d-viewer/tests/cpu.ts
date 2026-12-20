/**
 * CPU ms this thread spent in `work` (#497). A time budget in a unit test is measured in CPU time, not wall-clock: on
 * CI the whole suite runs in parallel on one runner, and the wall-clock there (5.7 s for work of ~0.2 s locally) is
 * mostly the wait for a core. CPU time does not count that wait.
 */
export function cpuMsOf<T>(work: () => T): { value: T; cpuMs: number } {
  const start = process.threadCpuUsage();
  const value = work();
  const spent = process.threadCpuUsage(start);
  return { value, cpuMs: (spent.user + spent.system) / 1000 };
}
