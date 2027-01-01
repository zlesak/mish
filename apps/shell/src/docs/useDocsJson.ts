import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { isApiError } from '@mish/api-client';
import type { RetryOutcome } from '@mish/ui/notification';

export type Loaded<T> =
  { status: 'loading' } | { status: 'missing' } | { status: 'failed' } | { status: 'ready'; data: T };

/** A load with a way to ask again after it failed. */
export type Retryable<T> = Loaded<T> & { readonly retry: () => Promise<RetryOutcome & { readonly data?: unknown }> };

/**
 * Asked when the page is opened: no retry and no waiting for the network (the notice comes at once), no reload behind
 * the reader's back.
 */
export const onOpen = {
  retry: false,
  networkMode: 'always',
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

// A 401 (the sign-in ran out) says nothing about the guide: it is a failed load, and a retry asks to sign in again.
const notFound = (error: unknown) => isApiError(error) && error.status === 404;

/** An error wins over an answer cached from an earlier visit: the guide may no longer be the reader's. */
export function loaded<T>(query: UseQueryResult<T>): Retryable<T> {
  const retry = () => query.refetch();
  // An error of an earlier visit says nothing while the server is being asked again.
  if (query.isError && query.isFetching) return { status: 'loading', retry };
  if (query.isError) return { status: notFound(query.error) ? 'missing' : 'failed', retry };
  return query.data === undefined ? { status: 'loading', retry } : { status: 'ready', data: query.data, retry };
}

/** The request for one static JSON file of the release; 404 answers null. */
export function docsFileQuery<T>(url: string | null) {
  return {
    queryKey: ['docs-file', url],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const response = await fetch(url!, { signal });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`docs file ${response.status}`);
      return (await response.json()) as T;
    },
    enabled: url !== null,
    ...onOpen,
    // Public files: an answer is kept only while the page shows it and is not asked for again meanwhile, so a later
    // visit starts with "loading" and an old page is never replaced by an error.
    gcTime: 0,
    staleTime: Infinity,
  };
}

/** One static JSON file of the release (`/docs/...`); 404 is "missing", anything else that fails is "failed". */
export function useDocsJson<T>(url: string | null): Retryable<T> {
  const query = useQuery(docsFileQuery<T>(url));
  const result = loaded(query);
  // A 404 is an answer, not an error to react-query: say "loading" while it is asked again, as `loaded` does.
  if (result.status === 'ready' && result.data === null)
    return { status: query.isFetching ? 'loading' : 'missing', retry: result.retry };
  if (url === null) return { status: 'missing', retry: result.retry };
  return result as Retryable<T>;
}
