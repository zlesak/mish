import { useQueries } from '@tanstack/react-query';
import { isApiError } from '@mish/api-client';
import { getGetChapterSummaryQueryOptions } from '@mish/api-client/chapters';
import { getGetQuizSummaryQueryOptions } from '@mish/api-client/quizzes';

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The names of chosen chapters that the page's own lists do not hold (past their first part, #719), each read by its id.
 * One that cannot be read stays without a name. The ids may come from the address and go into the path of a request:
 * only what can be an id (the API's `Id`) is asked for.
 */
export function useChapterNames(ids: readonly string[]): (id: string) => string | undefined {
  const asked = ids.filter((id) => ID.test(id));
  const found = useQueries({ queries: asked.map((id) => getGetChapterSummaryQueryOptions(id)) });
  return (id) => found[asked.indexOf(id)]?.data?.name ?? undefined;
}

/** The names of chosen quizzes, as {@link useChapterNames} (#724: the chip of one with no result to take it from). */
export function useQuizNames(ids: readonly string[]): (id: string) => string | undefined {
  const asked = ids.filter((id) => ID.test(id));
  const found = useQueries({ queries: asked.map((id) => getGetQuizSummaryQueryOptions(id)) });
  return (id) => found[asked.indexOf(id)]?.data?.name ?? undefined;
}

/** Is there no such chapter (404)? The query of {@link useChapterNames}, so one request for both. */
export function useChapterGone(id: string | null): boolean {
  const asked = id && ID.test(id) ? [id] : [];
  const found = useQueries({ queries: asked.map((i) => getGetChapterSummaryQueryOptions(i)) });
  const error: unknown = found[0]?.error;
  return isApiError(error) && error.status === 404;
}
