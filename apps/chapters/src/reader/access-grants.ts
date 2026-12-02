import { endOfLocalDay, startOfLocalDay } from '@mish/i18n';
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

export type IntervalResult =
  { ok: true; validFrom: string | null; validTo: string | null } | { ok: false; reason: 'order' | 'invalid' };

/**
 * The days of "Od" and "Do" (local, inclusive, empty = open) as the API's instants: from = the first instant of the
 * day, to = the last millisecond of its day. "Do" before "Od" is refused here as well as by the server (422).
 */
export function intervalToUtc(from: string, to: string): IntervalResult {
  try {
    const validFrom = from ? startOfLocalDay(from) : null;
    const validTo = to ? endOfLocalDay(to) : null;
    if (validFrom && validTo && validTo.getTime() <= validFrom.getTime()) return { ok: false, reason: 'order' };
    return { ok: true, validFrom: validFrom?.toISOString() ?? null, validTo: validTo?.toISOString() ?? null };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

/** Short tail of an id, the only thing told about a student whose name this page was not given. */
export const idTail = (id: string): string => id.slice(-6);
