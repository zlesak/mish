import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { abortableSleep } from '../../src/async/abortable-sleep';

describe('abortableSleep (#521)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const listeners = (c: AbortController) => getEventListeners(c.signal, 'abort').length;

  /** Whether the wait has ended, without moving the clock. */
  async function ended(wait: Promise<void>): Promise<boolean> {
    let done = false;
    void wait.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    return done;
  }

  it('ends after ms and leaves no listener or timer', async () => {
    const c = new AbortController();
    const wait = abortableSleep(1_000, c.signal);
    await vi.advanceTimersByTimeAsync(999);
    expect(await ended(wait)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await ended(wait)).toBe(true);
    expect(listeners(c)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an abort ends the wait at once and clears the timer', async () => {
    const c = new AbortController();
    const wait = abortableSleep(1_000, c.signal);
    c.abort();
    expect(await ended(wait)).toBe(true);
    expect(listeners(c)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a wake ends the wait at once and cleans up both', async () => {
    const c = new AbortController();
    let wake: (() => void) | undefined;
    const wait = abortableSleep(1_000, c.signal, (w) => (wake = w));
    wake!();
    expect(await ended(wait)).toBe(true);
    expect(listeners(c)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a signal that is already aborted ends the wait at once, with nothing to wake', async () => {
    const c = new AbortController();
    c.abort();
    const onWake = vi.fn();
    expect(await ended(abortableSleep(1_000, c.signal, onWake))).toBe(true);
    expect(onWake).not.toHaveBeenCalled();
    expect(listeners(c)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
