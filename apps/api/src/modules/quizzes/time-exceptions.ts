import { z } from 'zod';
import { subjectSchema } from '@mish/service-kit';
import type { GrantGroupFields } from '../../shared/grant-group';

/**
 * QZ-095 (#1013): more time at one quiz for a student or a group. One document per quiz, apart from the quiz itself: a
 * change is no new version of the quiz, a save of the quiz cannot lose it, and no view, copy or event of a quiz can
 * carry it. No reason is stored, and nothing at the person.
 */
export const TIME_EXCEPTIONS_COLLECTION = 'quizzes_time_exceptions';

export const MAX_TIME_EXCEPTIONS = 500;

const FACTORS = { 'x1.25': 1.25, 'x1.5': 1.5, x2: 2, unlimited: Number.POSITIVE_INFINITY } as const;
export type Allowance = keyof typeof FACTORS;

export type TimeTarget =
  { readonly type: 'user'; readonly userId: string } | { readonly type: 'group'; readonly groupId: string };

export interface TimeExceptionEntry {
  readonly id: string;
  readonly target: TimeTarget;
  readonly allowance: Allowance;
}

export interface TimeExceptionsDocument {
  _id: string;
  entries: TimeExceptionEntry[];
}

export interface TimeExceptionView extends TimeExceptionEntry, Partial<GrantGroupFields> {
  /** Only for a `user` target; null = the person is not known (any more). */
  readonly userName?: string | null;
}

export const timeExceptionInputSchema = z.object({
  target: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('user'), userId: subjectSchema }),
    z.strictObject({ type: z.literal('group'), groupId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }),
  ]),
  allowance: z.enum(['x1.25', 'x1.5', 'x2', 'unlimited']),
});
export type TimeExceptionInput = z.infer<typeof timeExceptionInputSchema>;

export const targetId = (target: TimeTarget): string => (target.type === 'user' ? target.userId : target.groupId);

export const sameTarget = (a: TimeTarget, b: TimeTarget): boolean => a.type === b.type && targetId(a) === targetId(b);

/** The most generous of the entries that are for `sub` or one of her groups; null = none is. */
export function allowanceFor(
  entries: readonly TimeExceptionEntry[],
  sub: string,
  groupIds: readonly string[],
): Allowance | null {
  const mine = new Set(groupIds);
  let best: Allowance | null = null;
  for (const { target, allowance } of entries) {
    if (target.type === 'user' ? target.userId !== sub : !mine.has(target.groupId)) continue;
    if (best === null || FACTORS[allowance] > FACTORS[best]) best = allowance;
  }
  return best;
}

/** The limit in minutes with the allowance: a started minute counts; 0 = no limit, which stays no limit. */
export function allowedMinutes(timeLimit: number, allowance: Allowance | null): number {
  if (allowance === null || timeLimit === 0) return timeLimit;
  return allowance === 'unlimited' ? 0 : Math.ceil(timeLimit * FACTORS[allowance]);
}
