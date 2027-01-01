import { isApiError } from '@mish/api-client';
import { problemMessage, useTranslation, type ProblemLike } from '@mish/i18n';

/** An API problem: an ApiError (or anything with a `code`). */
const isProblemLike = (error: unknown): error is ProblemLike =>
  typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string';

/**
 * The user's text of a failure: an API problem by its `code` + `params` from the catalogue (KD-02); a network error
 * (fetch threw) is an outage; anything else the generic text. `detail` is never shown.
 */
export function useProblemText(): (error: unknown) => string {
  const { i18n } = useTranslation('quiz-player');
  return (error) =>
    problemMessage(
      i18n,
      isProblemLike(error) ? error : { code: error instanceof TypeError ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_ERROR' },
    );
}

export const isSignedOut = (error: unknown) => isApiError(error) && error.status === 401;
