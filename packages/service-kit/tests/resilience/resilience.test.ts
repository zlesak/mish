import { describe, expect, it } from 'vitest';
import { ciMs } from '../../src/testing';
import {
  BrokenCircuitError,
  ClientError,
  createBreakerPolicy,
  TaskCancelledError,
} from '../../src/resilience/resilience';

describe('breaker policy (AS-07)', () => {
  it('cuts a slow call at the timeout', async () => {
    const policy = createBreakerPolicy({ timeoutMs: 50 });
    const started = Date.now();
    let aborted = false;
    const hanging = (signal: AbortSignal) => {
      signal.addEventListener('abort', () => (aborted = true));
      return new Promise<never>(() => undefined);
    };
    await expect(policy.execute(hanging)).rejects.toBeInstanceOf(TaskCancelledError);
    expect(aborted).toBe(true);
    // A hanging call never settles: the bound only has to be far above the 50 ms timeout (#497: scaled for CI).
    expect(Date.now() - started).toBeLessThan(ciMs(1_000));
  });

  it('opens after consecutive failures and refuses calls without making them', async () => {
    const policy = createBreakerPolicy({ timeoutMs: 100, failuresToOpen: 2, halfOpenAfterMs: 60_000 });
    let calls = 0;
    const failing = () => {
      calls++;
      return Promise.reject(new Error('down'));
    };
    await expect(policy.execute(failing)).rejects.toThrow('down');
    await expect(policy.execute(failing)).rejects.toThrow('down');
    expect(policy.isOpen()).toBe(true);
    await expect(policy.execute(failing)).rejects.toBeInstanceOf(BrokenCircuitError);
    expect(calls).toBe(2);
  });

  it('does not count client errors (e.g. an unknown kid) against the dependency', async () => {
    const policy = createBreakerPolicy({ timeoutMs: 100, failuresToOpen: 1 });
    await expect(policy.execute(() => Promise.reject(new ClientError('bad kid')))).rejects.toBeInstanceOf(ClientError);
    expect(policy.isOpen()).toBe(false);
  });
});
