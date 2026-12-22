export interface CancelWatcherOptions {
  /** Subscribes to in-process changes of the operation; returns the unsubscribe function. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Reads whether cancelling was requested. */
  readonly isRequested: () => Promise<boolean>;
  /** Called at most once, when a check finds the request. What it throws goes to `onError`. */
  readonly onRequested: () => void;
  /** A failed or unanswered check; the watcher goes on and checks again. What it throws becomes a process warning. */
  readonly onError: (error: unknown) => void;
  /** How often to look for a request this process was not notified about. */
  readonly pollMs: number;
  /** A query unanswered this long counts as failed and no longer holds up the next one. */
  readonly timeoutMs: number;
  /** The end of the job's run (timeout, shutdown, lost lease): a cancel request no longer matters to it. */
  readonly signal: AbortSignal;
}

/** Unanswered queries of one watcher, the abandoned ones included; at this many it waits for one of them to settle. */
export const MAX_QUERIES_IN_FLIGHT = 5;

/**
 * Watches one running operation for a cancel request: on every change notification and on a poll, waiting for one query at
 * a time for at most `timeoutMs`.
 * Returns the stop function, which releases the subscription and the timer; after it nothing is reported any more.
 * It also stops itself once the request is found or `signal` aborts.
 */
export function watchCancel(options: CancelWatcherOptions): () => void {
  const { signal } = options;
  if (signal.aborted) return () => undefined;
  let stopped = false;
  let changedMeanwhile = false;
  let inFlight = 0;
  /** Set while the watcher waits for a query: its time limit. */
  let waiting: NodeJS.Timeout | undefined;

  const report = (error: unknown): void => {
    try {
      options.onError(error);
    } catch (failure) {
      // The logger itself failed; the watcher goes on.
      process.emitWarning(`cancel check error could not be reported: ${String(failure)}`);
    }
  };
  const found = (): void => {
    stop();
    try {
      options.onRequested();
    } catch (error) {
      report(error);
    }
  };
  const next = (): void => {
    clearTimeout(waiting);
    waiting = undefined;
    // A change during the query may be newer than what it read.
    if (changedMeanwhile) check();
  };
  const check = (): void => {
    if (waiting !== undefined || inFlight >= MAX_QUERIES_IN_FLIGHT) return;
    changedMeanwhile = false;
    inFlight++;
    let abandoned = false;
    waiting = setTimeout(() => {
      abandoned = true;
      report(new Error(`cancel check unanswered after ${options.timeoutMs} ms`));
      next();
    }, options.timeoutMs);
    // The async wrapper turns a synchronous throw into a rejection.
    void (async () => options.isRequested())().then(
      (requested) => {
        inFlight--;
        if (stopped) return;
        // Also the late answer of an abandoned query: a request it saw is still a request.
        if (requested) found();
        else if (!abandoned) next();
      },
      (error: unknown) => {
        inFlight--;
        // An abandoned query has been reported already.
        if (stopped || abandoned) return;
        report(error);
        next();
      },
    );
  };

  const unsubscribe = options.subscribe(() => {
    if (waiting === undefined) check();
    else changedMeanwhile = true;
  });
  // A tick while the watcher waits for a query is dropped.
  const poll = setInterval(check, options.pollMs);
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    clearInterval(poll);
    clearTimeout(waiting);
    unsubscribe();
    signal.removeEventListener('abort', stop);
  };
  signal.addEventListener('abort', stop);
  return stop;
}
