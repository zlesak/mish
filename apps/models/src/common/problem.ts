import { failureMessage, useTranslation } from '@mish/i18n';

/**
 * The user's text of any failure, from the catalogue (`failureMessage` of @mish/i18n; `detail` is never shown). Also the
 * `error` of a failed operation (a plain Problem object from the SSE stream).
 */
export function useProblemText(): (error: unknown) => string {
  const { i18n } = useTranslation('models');
  return (error) => failureMessage(i18n, error);
}
