import type { ChapterAccessGrant } from '@mish/api-client/chapters';

/**
 * The server decides who may read (CRS-016…019); these helpers only describe what the server sent and prepare what
 * it will be sent. Nothing here grants or refuses anything.
 */

/** Only a direct grant is removed here; an inherited one (from a course) is removed in the course (`GRANT_INHERITED`). */
export const isRemovable = (grant: ChapterAccessGrant): boolean => grant.origin.type === 'direct';

/**
 * A published chapter that no active grant reaches is visible to nobody but its owner and the admins: say so
 * (DETAIL V11-8). A draft has no readers by design, so it gets no warning.
 */
export const needsGrantWarning = (state: string | undefined, grants: readonly ChapterAccessGrant[]): boolean =>
  state === 'published' && !grants.some((grant) => grant.active === true);

/** Short tail of an id, the only thing told about a student whose name this page was not given. */
export const idTail = (id: string): string => id.slice(-6);
