import { afterEach, describe, expect, it, vi } from 'vitest';

let status = 'signed-in';
vi.mock('@mish/auth', () => ({ getAuthClient: () => ({ getState: () => ({ status }) }) }));
const { afterWaiting, SAVE_SLOW_MS } = await import('../src/waiting');

afterEach(() => vi.useRealTimers());

describe('afterWaiting (#715)', () => {
  it('counts only the time in a signed-in session', () => {
    vi.useFakeTimers();
    const then = vi.fn();
    status = 'expired';
    afterWaiting(SAVE_SLOW_MS, then);
    vi.advanceTimersByTime(60_000);
    expect(then).not.toHaveBeenCalled();
    status = 'signed-in';
    vi.advanceTimersByTime(SAVE_SLOW_MS - 1000);
    expect(then).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(then).toHaveBeenCalledOnce();
  });
});
