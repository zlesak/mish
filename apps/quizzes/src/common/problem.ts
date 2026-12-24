import { failureMessage, useTranslation } from '@mish/i18n';

/**
 * The user's text of any failure, from the catalogue (`failureMessage` of @mish/i18n). `namespace` is the area's own
 * catalogue, so a page loads no other area's texts (one copy for the listing, editor, results and overview,
 * DEVCR-M3-10 NIT-6; the player keeps its own, which tells an outage from a refusal).
 */
export function useProblemText(
  namespace: 'quizzes' | 'quiz-editor' | 'quiz-results' = 'quizzes',
): (error: unknown) => string {
  const { i18n } = useTranslation(namespace);
  return (error) => failureMessage(i18n, error);
}
