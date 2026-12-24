import { useQueries, type QueryKey, type UseQueryOptions } from '@tanstack/react-query';

/** The API's largest page (`Size` maximum). */
export const PAGE_MAX = 100;

interface Listed<E> {
  total: number;
  elements: readonly E[];
}

/**
 * The pages after `first` (#724), when it says there are more, up to `maxPages` in all, each of {@link PAGE_MAX}.
 * `elements`: everything read, each id once. `read`: with the total, what a note of a part shown is made of; nothing
 * while a page is on its way. A page that failed leaves `read` shorter than its total, so the note says so.
 */
export function useFurtherPages<E extends { id?: string }, P extends Listed<E>, TError, TKey extends QueryKey>(
  first: (P & Listed<E>) | undefined,
  options: (page: number) => UseQueryOptions<P, TError, P, TKey>,
  { maxPages, enabled = true }: { maxPages: number; enabled?: boolean },
): { elements: E[]; read: Listed<E> | undefined } {
  const count = enabled ? Math.min(Math.ceil((first?.total ?? 0) / PAGE_MAX), maxPages) : 0;
  const further = useQueries({
    // Not again on every focus of the window.
    queries: Array.from({ length: Math.max(0, count - 1) }, (_, i) => ({ ...options(i + 1), staleTime: 30_000 })),
  });
  const seen = new Set<string>();
  const elements = [first, ...further.map((q) => q.data as P | undefined)]
    .flatMap((page): readonly E[] => page?.elements ?? [])
    .filter((e) => e.id === undefined || (!seen.has(e.id) && !!seen.add(e.id)));
  const loading = further.some((q) => q.isPending);
  return { elements, read: first && !loading ? { total: first.total, elements } : undefined };
}
