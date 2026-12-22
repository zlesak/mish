import type { QueryKey } from '@tanstack/react-query';

// How an editor reads the object it edits (#523): one rule for the model, chapter, quiz and course editors.

/**
 * The key an editor reads its object under when a page also reads it (the detail, the reader, the course page). Sharing
 * the page's key would hand the editor the page's cached copy, and every refetch the page's defaults ask for. It starts
 * with the page's key, so invalidating that one still reaches the editor.
 */
export const editorQueryKey = (pageKey: QueryKey): QueryKey => [...pageKey, 'editor'];

/**
 * The query options of an editor's object. The form is the author's: the object is read once, when the editor opens, and
 * again only when the editor asks (its own save, "Načíst aktuální verzi"), never in the background – a focus or reconnect
 * refetch would start the form again and drop unsaved work. Someone else's change surfaces as the 409 on save.
 *
 * The copy is dropped once the editor is left, so the next opening reads a fresh one. That holds only for a key no page
 * shares (TanStack keeps a query for the longest `gcTime` it was ever given): see `editorQueryKey`.
 */
export const editorQuery = (queryKey: QueryKey) => ({
  queryKey,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  staleTime: Infinity,
  gcTime: 0,
});
