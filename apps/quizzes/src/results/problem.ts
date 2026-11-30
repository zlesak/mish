import { isApiError } from '@mish/api-client';
import { problemMessage, useTranslation } from '@mish/i18n';

/**
 * The user's text of any failure: an API problem by its `code` + `params` from the catalogue (KD-02), anything else
 * (a network error, a bug) the generic INTERNAL_ERROR text. `detail` is never shown. (Results and overview own this
 * copy: the shared `common/` of the remote belongs to the listing item.)
 */
export function useProblemText(): (error: unknown) => string {
  const { i18n } = useTranslation('quiz-results');
  return (error) => problemMessage(i18n, isApiError(error) ? error : { code: 'INTERNAL_ERROR' });
}
