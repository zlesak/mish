// The other copies of a chapter the app holds, once the editor has written it.
import type { QueryClient } from '@tanstack/react-query';
import { getGetChapterQueryKey, getListChaptersQueryKey } from '@mish/api-client/chapters';

/** #559: a page not on screen must not show its old copy while it reads again. */
export function dropCopies(queryClient: QueryClient, id: string): void {
  if (id) queryClient.removeQueries({ queryKey: getGetChapterQueryKey(id), exact: true, type: 'inactive' });
  queryClient.removeQueries({ queryKey: getListChaptersQueryKey(), type: 'inactive' });
}

/** `exact`: only the page's own copy, not the editor's under the same key. */
export function invalidateCopies(queryClient: QueryClient, id: string, exact: boolean) {
  dropCopies(queryClient, id);
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: getGetChapterQueryKey(id), exact }),
    queryClient.invalidateQueries({ queryKey: getListChaptersQueryKey() }),
  ]);
}
