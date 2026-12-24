import { failureMessage, useTranslation } from '@mish/i18n';

/** The user's text of any failure, from the catalogue (`failureMessage` of @mish/i18n; `detail` is never shown). */
export function useProblemText(): (error: unknown) => string {
  const { i18n } = useTranslation('chapters');
  return (error) => failureMessage(i18n, error);
}
