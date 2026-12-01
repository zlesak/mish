import { isApiError } from '@mish/api-client';
import { problemMessage, useTranslation } from '@mish/i18n';

/**
 * The user's text of any failure: an API problem by its `code` + `params` from the catalogue (KD-02), anything else
 * (a network error, a bug) the generic INTERNAL_ERROR text. `detail` is never shown. `namespace` is the area's own
 * catalogue, so a page loads no other area's texts (one copy for the listing, editor, results and overview,
 * DEVCR-M3-10 NIT-6; the player keeps its own, which tells an outage from a refusal).
 */
export function useProblemText(
  namespace: 'quizzes' | 'quiz-editor' | 'quiz-results' = 'quizzes',
): (error: unknown) => string {
  const { i18n } = useTranslation(namespace);
  return (error) => problemMessage(i18n, isApiError(error) ? error : { code: 'INTERNAL_ERROR' });
}
