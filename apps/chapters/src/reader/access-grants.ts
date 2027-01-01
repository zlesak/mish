import type { ChapterAccessGrant } from '@mish/api-client/chapters';
import type { TFunction } from '@mish/i18n';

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

/** Whom a grant is for, in words. `name`: of a student the server has not named. */
export function targetLabel(t: TFunction, grant: ChapterAccessGrant, name?: string): string {
  const { target } = grant;
  if (target.type === 'all-authenticated') return t('access:target.all');
  if (target.type === 'group') {
    const { groupName, groupOwnerName } = grant;
    if (!groupName) return t('access:target.groupGone');
    if (groupOwnerName === undefined) return t('access:target.group', { name: groupName });
    return groupOwnerName
      ? t('access:target.groupOwned', { name: groupName, owner: groupOwnerName })
      : t('access:target.groupOwnerUnknown', { name: groupName });
  }
  const student = grant.userName || name;
  return student
    ? t('access:target.user', { name: student })
    : t('access:target.userUnknown', { tail: idTail(target.userId ?? '') });
}

/** From when until when, in words. */
export function intervalLabel(
  t: TFunction,
  format: { date: (instant: string) => string },
  interval: { validFrom?: string | null | undefined; validTo?: string | null | undefined },
): string {
  const from = interval.validFrom ? format.date(interval.validFrom) : null;
  const to = interval.validTo ? format.date(interval.validTo) : null;
  if (from && to) return t('access:interval.range', { from, to });
  if (from) return t('access:interval.from', { from });
  if (to) return t('access:interval.to', { to });
  return t('access:interval.always');
}
