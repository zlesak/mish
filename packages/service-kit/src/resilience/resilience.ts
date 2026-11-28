import {
  circuitBreaker,
  CircuitState,
  ConsecutiveBreaker,
  handleWhen,
  timeout,
  TimeoutStrategy,
  wrap,
  BrokenCircuitError,
  TaskCancelledError,
} from 'cockatiel';

export { BrokenCircuitError, TaskCancelledError } from 'cockatiel';

export interface BreakerOptions {
  /** Every attempt is cut after this many milliseconds. */
  readonly timeoutMs: number;
  /** Consecutive failures that open the circuit. */
  readonly failuresToOpen?: number;
  /** How long the circuit stays open before one trial call (half-open). */
  readonly halfOpenAfterMs?: number;
  /** Which errors count as a failure of the dependency; by default all except ones the predicate excludes. */
  readonly isFailure?: (e: Error) => boolean;
}

export interface BreakerPolicy {
  execute<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /** True while calls are refused without trying (open circuit). */
  readonly isOpen: () => boolean;
}

/**
 * AS-07: every outbound call (Keycloak, clamd, Moodle) gets a timeout and a circuit breaker, so a slow dependency
 * fails fast instead of tying up every request (#95 degraded modes). Retries are left to the caller: most of our
 * calls happen inside a user request, where a retry multiplies the wait.
 */
export function createBreakerPolicy(options: BreakerOptions): BreakerPolicy {
  const breaker = circuitBreaker(
    handleWhen((e) => !(e instanceof ClientError) && (!(e instanceof Error) || (options.isFailure?.(e) ?? true))),
    {
      halfOpenAfter: options.halfOpenAfterMs ?? 10_000,
      breaker: new ConsecutiveBreaker(options.failuresToOpen ?? 5),
    },
  );
  const policy = wrap(breaker, timeout(options.timeoutMs, TimeoutStrategy.Aggressive));
  return {
    execute: (fn) => policy.execute(({ signal }) => fn(signal)),
    isOpen: () => breaker.state === CircuitState.Open,
  };
}

/** Throw (or wrap) an error in ClientError when the caller, not the dependency, is at fault; the breaker ignores it. */
export class ClientError extends Error {}

export function isTimeoutOrOpen(e: unknown): boolean {
  return e instanceof TaskCancelledError || e instanceof BrokenCircuitError;
}
