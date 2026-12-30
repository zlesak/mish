import type { DefaultOptions } from '@tanstack/react-query';

// The `retry` of every query (zlesak/mish#391, #410): the default of the shell's QueryClient, which the remotes share
// (@tanstack/react-query is an MF singleton, the shell renders the one QueryClientProvider).

/** TanStack Query's default: up to 3 retries. */
const DEFAULT_RETRIES = 3;

/**
 * The status of an API answer, read from the Problem's shape (numeric `status`, string `code`), not by `instanceof`:
 * @mish/api-client is not an MF singleton, so a remote's `ApiError` is another class than the shell's copy.
 */
function problemStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return typeof status === 'number' && typeof code === 'string' ? status : undefined;
}

/**
 * `retry` for a query whose 4xx will not change by asking again: a refused request (400 invalid, 403, 404, …) fails at
 * once with its own message instead of after three more requests. 408 and 429 are momentary and, like a network error
 * or a 5xx, keep the default retries. A 401 is never retried: @mish/auth has already refreshed or waited through the
 * re-login, and a retry would ask the user again (reopen the session-expired dialog they dismissed).
 */
export function retryUnlessRefused(failureCount: number, error: unknown): boolean {
  const status = problemStatus(error);
  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) return false;
  return failureCount < DEFAULT_RETRIES;
}

/**
 * `retry` of a picture in a list (MOD-041): decoration, so after what may pass (a 5xx, a lost network) it is asked for
 * once more and no more; a place without it says nothing.
 */
export function retryPicture(failureCount: number, error: unknown): boolean {
  return failureCount < 1 && retryUnlessRefused(failureCount, error);
}

/**
 * `defaultOptions` of the page's QueryClient (the shell's `createQueryClient`; the remotes' tests build theirs from it,
 * so the two cannot drift). Mutations keep TanStack's default: no retry.
 */
export const queryDefaults = { queries: { retry: retryUnlessRefused } } as const satisfies DefaultOptions;
