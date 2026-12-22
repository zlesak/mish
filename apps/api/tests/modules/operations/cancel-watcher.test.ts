import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_QUERIES_IN_FLIGHT,
  watchCancel,
  type CancelWatcherOptions,
} from '../../../src/modules/operations/cancel-watcher';

/** A watcher whose queries the test answers one by one. */
function watch(overrides: Partial<CancelWatcherOptions> = {}) {
  const listeners = new Set<() => void>();
  const queries: { resolve: (requested: boolean) => void; reject: (error: unknown) => void }[] = [];
  const onRequested = vi.fn();
  const onError = vi.fn();
  const run = new AbortController();
  const stop = watchCancel({
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isRequested: () => new Promise<boolean>((resolve, reject) => queries.push({ resolve, reject })),
    onRequested,
    onError,
    pollMs: 1_000,
    timeoutMs: 5_000,
    signal: run.signal,
    ...overrides,
  });
  return {
    queries,
    onRequested,
    onError,
    run,
    stop,
    listeners,
    notify: () => listeners.forEach((listener) => listener()),
  };
}
const settle = () => vi.advanceTimersByTimeAsync(0);
const released = (w: ReturnType<typeof watch>) => {
  expect(w.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
};

describe('watchCancel (#520)', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('finds a request on a change notification, without waiting for the poll, and releases everything', async () => {
    const w = watch();
    w.notify();
    w.queries[0]!.resolve(true);
    await settle();
    expect(w.onRequested).toHaveBeenCalledTimes(1);
    released(w);
  });

  it('finds a request by polling', async () => {
    const w = watch();
    await vi.advanceTimersByTimeAsync(1_000);
    w.queries[0]!.resolve(true);
    await settle();
    expect(w.onRequested).toHaveBeenCalledTimes(1);
    released(w);
  });

  it('reports a failed query and finds the request with a later one', async () => {
    const w = watch();
    w.notify();
    const failure = new Error('mongo is down');
    w.queries[0]!.reject(failure);
    await settle();
    expect(w.onError).toHaveBeenCalledWith(failure);
    await vi.advanceTimersByTimeAsync(1_000);
    w.queries[1]!.resolve(true);
    await settle();
    expect(w.onRequested).toHaveBeenCalledTimes(1);
  });

  it('never overlaps queries: ticks are dropped, a change during a query gives exactly one more', async () => {
    const w = watch();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(w.queries).toHaveLength(1);
    w.queries[0]!.resolve(false);
    await settle();
    expect(w.queries).toHaveLength(1);
    w.notify();
    w.notify();
    w.notify();
    expect(w.queries).toHaveLength(2);
    w.queries[1]!.resolve(false);
    await settle();
    expect(w.queries).toHaveLength(3);
    w.queries[2]!.resolve(false);
    await settle();
    expect(w.queries).toHaveLength(3);
    w.stop();
  });

  it.each([
    ['answers', (q: ReturnType<typeof watch>['queries'][number]) => q.resolve(true)],
    ['fails', (q: ReturnType<typeof watch>['queries'][number]) => q.reject(new Error('late'))],
  ])('does nothing when a query in flight %s after the stop', async (_name, finish) => {
    const w = watch();
    w.notify();
    w.notify();
    w.stop();
    released(w);
    finish(w.queries[0]!);
    await settle();
    expect(w.queries).toHaveLength(1);
    expect(w.onRequested).not.toHaveBeenCalled();
    expect(w.onError).not.toHaveBeenCalled();
  });

  it('releases everything when the run is aborted (timeout, shutdown, lost lease)', () => {
    const w = watch();
    w.run.abort();
    released(w);
  });

  it('gives up on an unanswered query, checks again, and reports it once even if it fails later', async () => {
    const w = watch();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(w.onError).toHaveBeenCalledTimes(1);
    expect(w.queries).toHaveLength(2);
    w.queries[0]!.reject(new Error('connection dropped'));
    await settle();
    expect(w.onError).toHaveBeenCalledTimes(1);
    // The late failure did not end the wait for the second query.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(w.queries).toHaveLength(2);
    w.queries[1]!.resolve(true);
    await settle();
    expect(w.onRequested).toHaveBeenCalledTimes(1);
    released(w);
  });

  it('cancels on the late answer of an abandoned query', async () => {
    const w = watch();
    await vi.advanceTimersByTimeAsync(6_000);
    w.queries[0]!.resolve(true);
    await settle();
    expect(w.onRequested).toHaveBeenCalledTimes(1);
    released(w);
    w.queries[1]!.resolve(true);
    await settle();
    expect(w.onRequested).toHaveBeenCalledTimes(1);
  });

  it('keeps a bounded number of queries in flight while none is answered, and goes on when one settles', async () => {
    const w = watch();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(MAX_QUERIES_IN_FLIGHT).toBe(5);
    expect(w.queries).toHaveLength(MAX_QUERIES_IN_FLIGHT);
    expect(w.onError).toHaveBeenCalledTimes(MAX_QUERIES_IN_FLIGHT);
    w.queries[0]!.resolve(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(w.queries).toHaveLength(MAX_QUERIES_IN_FLIGHT + 1);
    w.stop();
    released(w);
  });

  it('goes on after more failed queries than may be in flight', async () => {
    const w = watch();
    for (let i = 0; i <= MAX_QUERIES_IN_FLIGHT; i++) {
      await vi.advanceTimersByTimeAsync(1_000);
      w.queries[i]!.reject(new Error('mongo is down'));
      await settle();
    }
    await vi.advanceTimersByTimeAsync(1_000);
    w.queries[MAX_QUERIES_IN_FLIGHT + 1]!.resolve(true);
    await settle();
    expect(w.onError).toHaveBeenCalledTimes(MAX_QUERIES_IN_FLIGHT + 1);
    expect(w.onRequested).toHaveBeenCalledTimes(1);
  });

  it('keeps waiting for the current query when an abandoned one answers that nothing was requested', async () => {
    const w = watch();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(w.queries).toHaveLength(2);
    w.queries[0]!.resolve(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(w.queries).toHaveLength(2);
    w.stop();
    released(w);
  });

  it('reports a query that throws instead of rejecting, and checks again', async () => {
    const failure = new Error('client is closed');
    const isRequested = vi.fn<() => Promise<boolean>>(() => {
      throw failure;
    });
    const w = watch({ isRequested });
    w.notify();
    await settle();
    expect(w.onError).toHaveBeenCalledWith(failure);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(isRequested).toHaveBeenCalledTimes(2);
    w.stop();
  });

  it.each(['stop', 'abort'] as const)('releases the query time limit on %s', async (end) => {
    const w = watch();
    await vi.advanceTimersByTimeAsync(1_000);
    if (end === 'stop') w.stop();
    else w.run.abort();
    released(w);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(w.onError).not.toHaveBeenCalled();
  });

  it('goes on checking when onError throws', async () => {
    const onError = vi.fn(() => {
      throw new Error('logger broke');
    });
    const w = watch({ onError });
    w.notify();
    w.queries[0]!.reject(new Error('mongo is down'));
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(w.queries).toHaveLength(2);
    // The same for the report of an unanswered query.
    await vi.advanceTimersByTimeAsync(6_000);
    expect(w.queries).toHaveLength(3);
    w.stop();
  });

  it('reports what onRequested throws', async () => {
    const failure = new Error('abort listener broke');
    const onRequested = vi.fn(() => {
      throw failure;
    });
    const w = watch({ onRequested });
    w.notify();
    w.queries[0]!.resolve(true);
    await settle();
    expect(w.onError).toHaveBeenCalledWith(failure);
    released(w);
  });

  it('does not subscribe, set a timer or query when the run is already aborted', async () => {
    const subscribe = vi.fn(() => () => undefined);
    const w = watch({ subscribe, signal: AbortSignal.abort() });
    expect(subscribe).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(w.queries).toHaveLength(0);
    w.stop();
  });
});
