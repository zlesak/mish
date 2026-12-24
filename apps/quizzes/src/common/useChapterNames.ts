import { useQueries } from '@tanstack/react-query';
import { getGetChapterSummaryQueryOptions } from '@mish/api-client/chapters';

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
