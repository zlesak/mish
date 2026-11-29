import { problemMessage, useTranslation, type ProblemLike } from '@mish/i18n';

/** An API problem: an ApiError, or the `error` of a failed operation (a plain Problem object from the SSE stream). */
const isProblemLike = (error: unknown): error is ProblemLike =>
  typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string';

/**
 * The user's text of any failure: an API problem by its `code` + `params` from the catalogue (KD-02), anything else
 * (a network error, a bug) the generic INTERNAL_ERROR text. `detail` is never shown.
 */
export function useProblemText(): (error: unknown) => string {
  const { i18n } = useTranslation('models');
  return (error) => problemMessage(i18n, isProblemLike(error) ? error : { code: 'INTERNAL_ERROR' });
}
