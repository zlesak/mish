import { useQueries } from '@tanstack/react-query';
import { getGetChapterSummaryQueryOptions } from '@mish/api-client/chapters';

/**
 * The names of chosen chapters that the page's own lists do not hold (past their first part, #719), each read by its id.
 * One that cannot be read stays without a name.
 */
export function useChapterNames(ids: readonly string[]): (id: string) => string | undefined {
  const found = useQueries({ queries: ids.map((id) => getGetChapterSummaryQueryOptions(id)) });
  return (id) => found[ids.indexOf(id)]?.data?.name ?? undefined;
}
