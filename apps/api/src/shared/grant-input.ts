import { err, ok, subjectSchema, type AppError, type Result } from '@mish/service-kit';
import { z } from 'zod';

const dateTime = z.iso.datetime({ offset: true });

/** AccessGrantInput (common.yaml), the same for a chapter grant and a course grant. */
export const accessGrantInputSchema = z.object({
  target: z.strictObject({
    type: z.enum(['user', 'group', 'all-authenticated']),
    userId: subjectSchema.optional(),
    groupId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
  }),
  validFrom: dateTime.nullable().optional(),
  validTo: dateTime.nullable().optional(),
});
export type AccessGrantInput = z.infer<typeof accessGrantInputSchema>;

export type GrantTarget =
  | { readonly type: 'user'; readonly userId: string }
  | { readonly type: 'group'; readonly groupId: string }
  | { readonly type: 'all-authenticated' };

/** What makes two grants the same access: whom they are for and from when to when. */
export interface GrantedAccess {
  readonly target: { readonly type: string; readonly userId?: string; readonly groupId?: string };
  readonly validFrom: Date | null;
  readonly validTo: Date | null;
}

/**
 * CRS-042: the same access is stored once. Same target and same interval, compared as instants (a missing bound only
 * equals a missing bound). A writer compares inside the transaction that writes the document holding the grants, so of
 * two simultaneous requests one is retried and finds the other's grant.
 */
export function sameGrant(a: GrantedAccess, b: GrantedAccess): boolean {
  return (
    a.target.type === b.target.type &&
    a.target.userId === b.target.userId &&
    a.target.groupId === b.target.groupId &&
    a.validFrom?.getTime() === b.validFrom?.getTime() &&
    a.validTo?.getTime() === b.validTo?.getTime()
  );
}

/** CRS-003: the grant is valid `now`: inside [validFrom, validTo], bounds included, a missing bound = unbounded. */
export function grantActive(grant: Pick<GrantedAccess, 'validFrom' | 'validTo'>, now: Date): boolean {
  return (
    (grant.validFrom === null || grant.validFrom.getTime() <= now.getTime()) &&
    (grant.validTo === null || grant.validTo.getTime() >= now.getTime())
  );
}

/** The validity of a grant; `reversed`: both bounds are given and `validTo` is not after `validFrom`. */
export function parseInterval(input: Pick<AccessGrantInput, 'validFrom' | 'validTo'>): {
  validFrom: Date | null;
  validTo: Date | null;
  reversed: boolean;
} {
  const validFrom = input.validFrom ? new Date(input.validFrom) : null;
  const validTo = input.validTo ? new Date(input.validTo) : null;
  const reversed = validFrom !== null && validTo !== null && validTo.getTime() <= validFrom.getTime();
  return { validFrom, validTo, reversed };
}

/**
 * What one new grant may be: a `user` target names the user, a `group` target a group `grantableGroup` answers for
 * (the caller's own, an admin any: CRS-019; null looks like a missing group), `validTo` comes after `validFrom`.
 * Every fault is reported at once (422 VALIDATION_FAILED).
 */
export async function parseGrantInput<TGroup extends { readonly id: string }>(
  input: AccessGrantInput,
  grantableGroup: (groupId: string) => Promise<TGroup | null>,
): Promise<
  Result<{ target: GrantTarget; group: TGroup | null; validFrom: Date | null; validTo: Date | null }, AppError>
> {
  const { type, userId, groupId } = input.target;
  const errors: { pointer: string; code: string }[] = [];
  let target: GrantTarget = { type: 'all-authenticated' };
  let group: TGroup | null = null;
  if (type === 'user') {
    if (userId === undefined) errors.push({ pointer: '/target/userId', code: 'ACCESS_TARGET_USER_REQUIRED' });
    else target = { type, userId };
  } else if (type === 'group') {
    group = groupId === undefined ? null : await grantableGroup(groupId);
    if (group === null) errors.push({ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' });
    else target = { type, groupId: group.id };
  }
  const { validFrom, validTo, reversed } = parseInterval(input);
  if (reversed) errors.push({ pointer: '/validTo', code: 'ACCESS_GRANT_INTERVAL_INVALID' });
  // A target left at the default is never used: every branch that could not set it has recorded an error.
  if (errors.length > 0) return err({ code: 'VALIDATION_FAILED', errors });
  return ok({ target, group, validFrom, validTo });
}
