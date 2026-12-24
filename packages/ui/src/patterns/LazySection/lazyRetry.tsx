import { createElement, lazy, type ComponentType } from 'react';

/** What `React.lazy` accepts. */
type Loadable = Awaited<ReturnType<Parameters<typeof lazy>[0]>>['default'];

/** The code of a lazy part did not arrive. */
export class LoadFailure extends Error {
  constructor(
    override readonly cause: unknown,
    /** Gives the part a new lazy component; only once the failed one is no longer rendered. */
    readonly renew: () => void,
    /** Asks for the code again. */
    readonly retry: () => Promise<unknown>,
  ) {
    super('lazy part not loaded');
  }
}

let loadFailed = false;

/**
 * From the first load that failed on, any module of the page may be half built: the bundler keeps one that threw while
 * it was evaluated (a shared module it imports did not arrive) and hands it to whoever asks next. An error of a lazy
 * part is then no longer a sign of a bug in it.
 */
export const hasLoadFailed = (): boolean => loadFailed;

/**
 * For code loaded by hand, not through {@link lazyRetry}: after a load that did not arrive, later lazy parts keep their
 * errors (see {@link hasLoadFailed}) and shared modules are asked for again.
 */
export function noteFailedLoad(cause: unknown): boolean {
  if (!loadFailed && !isLoadError(cause)) return false;
  loadFailed = true;
  forgetRejectedShares();
  return true;
}

/** Whether `error` is itself a failed load, whatever failed before. */
export const isFailedLoad = (error: unknown): boolean => error instanceof LoadFailure || isLoadError(error);

/** A script or a stylesheet did not arrive: the bundler's errors and the Module Federation runtime's. */
function isLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'ChunkLoadError' ||
    (error as Error & { code?: string }).code === 'CSS_CHUNK_LOAD_FAILED' ||
    /RUNTIME-00[18]\b/.test(error.message)
  );
}

type Shares = Record<string, Record<string, Record<string, Record<string, { loading?: Promise<unknown> }>>>>;

/**
 * The Module Federation runtime (2.9) keeps the rejected load of a shared module (`loading`) for good, so a remote's
 * `import('@mish/ui/…')` would fail for ever: forget the rejected ones, the next import() fetches again.
 */
function forgetRejectedShares(): void {
  try {
    const shares = (globalThis as { __FEDERATION__?: { __SHARE__?: Shares } }).__FEDERATION__?.__SHARE__;
    for (const scopes of Object.values(shares ?? {}))
      for (const names of Object.values(scopes))
        for (const versions of Object.values(names))
          for (const share of Object.values(versions)) void share.loading?.catch(() => delete share.loading);
  } catch (error) {
    // Internals of a shape this does not know: a retry may then not help, and the message says what does.
    console.warn('shared loads not cleared', error);
  }
}

/**
 * `React.lazy` that can be tried again: it keeps a rejected import for good, so after a failure the part gets a new lazy
 * component. Use it inside {@link LazySection}, which shows the failure.
 */
export function lazyRetry<T extends Loadable>(load: () => Promise<{ default: T }>): T {
  const attempt = (): Promise<{ default: T }> =>
    load().catch((cause: unknown) => {
      // Any other error before the first failed load is a bug of the module: it stays what it is.
      if (!noteFailedLoad(cause)) throw cause;
      throw new LoadFailure(cause, renew, attempt);
    });
  let Current = lazy(attempt);
  const renew = () => {
    Current = lazy(attempt);
  };
  const Retryable = (props: object) => createElement(Current as unknown as ComponentType<object>, props);
  return Retryable as unknown as T;
}
