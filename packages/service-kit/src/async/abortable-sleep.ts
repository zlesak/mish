/**
 * Waits `ms`, or less when `signal` aborts or the caller wakes it. A poll loop waits on a signal that lives as long as
 * the process, so every way out removes the abort listener and clears the timer (#521).
 * `onWake` receives the function that ends this wait early; it is not called when the signal is already aborted.
 */
export function abortableSleep(ms: number, signal: AbortSignal, onWake?: (wake: () => void) => void): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    onWake?.(done);
  });
}
