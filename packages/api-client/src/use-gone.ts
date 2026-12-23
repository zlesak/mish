import { useEffect } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';

/**
 * A read that said the object is not there, or may not be seen (`gone`), takes the cached copy with it: the cache keeps
 * the data of an earlier read, and a later failure of another kind (an outage, a timeout, the session over) would show
 * it again. Only a read that works brings it back. For the pages that show an object; a list keeps its copy.
 */
export function useDropGone(queryKey: QueryKey, gone: boolean): void {
  const client = useQueryClient();
  useEffect(() => {
    if (!gone) return;
    const query = client.getQueryCache().find({ queryKey, exact: true });
    if (query?.state.data !== undefined) query.setState({ data: undefined });
  });
}
