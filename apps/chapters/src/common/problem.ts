import { isApiError } from '@mish/api-client';
import { problemMessage, useTranslation } from '@mish/i18n';

/**
 * The user's text of any failure: an API problem by its `code` + `params` from the catalogue (KD-02), anything else
 * (a network error, a bug) the generic INTERNAL_ERROR text. `detail` is never shown.
 */
export function useProblemText(): (error: unknown) => string {
  const { i18n } = useTranslation('chapters');
  return (error) => problemMessage(i18n, isApiError(error) ? error : { code: 'INTERNAL_ERROR' });
}

/** TanStack Query's default: up to 3 retries. */
const DEFAULT_RETRIES = 3;

/**
 * `retry` for a query whose 4xx will not change by asking again (zlesak/mish#391): a refused request (400 invalid,
 * 403, 404, …) fails at once with its own message instead of after three more requests. 408 and 429 are momentary and,
 * like a network error or a 5xx, keep the default retries. A 401 never gets here retryable: @mish/auth has already
 * waited through the re-login.
 */
export function retryUnlessRefused(failureCount: number, error: unknown): boolean {
  if (isApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429)
    return false;
  return failureCount < DEFAULT_RETRIES;
}
