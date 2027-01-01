// What "Přidat zpřístupnění" sends, and how one create ends (#1012): no React, no texts.
import { failureOutcome, madeId } from '@mish/api-client';
import { createIdempotencyKey, type IdempotencyKey } from '@mish/api-client/idempotency';
import type { AccessGrantInput } from '@mish/api-client/chapters';
import { intervalToUtc } from './interval';

export type GrantKind = 'all' | 'group' | 'user';

/** The fields of the form that are missing or wrong. */
export interface GrantProblems {
  kind?: true;
  group?: true;
  student?: true;
  from?: 'invalid';
  to?: 'order';
}

/** The body of the create from what the form holds, or what to ask for instead. */
export function grantInput({
  kind,
  groupId,
  studentId,
  from,
  to,
}: {
  kind: GrantKind | null;
  groupId: string | null;
  studentId: string | undefined;
  from: string;
  to: string;
}): { input: AccessGrantInput } | { problems: GrantProblems } {
  const problems: GrantProblems = {};
  if (kind === null) problems.kind = true;
  if (kind === 'group' && !groupId) problems.group = true;
  if (kind === 'user' && studentId === undefined) problems.student = true;
  const interval = intervalToUtc(from, to);
  if (!interval.ok) {
    if (interval.reason === 'order') problems.to = 'order';
    else problems.from = 'invalid';
  }
  if (Object.keys(problems).length > 0 || kind === null || !interval.ok) return { problems };

  const target: AccessGrantInput['target'] =
    kind === 'all'
      ? { type: 'all-authenticated' }
      : kind === 'group'
        ? { type: 'group', groupId: groupId ?? '' }
        : { type: 'user', userId: studentId ?? '' };
  return {
    input: {
      target,
      ...(interval.validFrom ? { validFrom: interval.validFrom } : {}),
      ...(interval.validTo ? { validTo: interval.validTo } : {}),
    },
  };
}

/** What the form needs of a listed grant of a chapter or a course. */
export type ListedGrant = Pick<AccessGrantInput, 'target' | 'validFrom' | 'validTo'> & {
  id: string;
  creatorId?: string | null;
  /** A chapter's only: `course` = inherited from a course, never made by this form. */
  origin?: { type: string };
};

/**
 * The grant asks for the same target and days as `input`, is this form's kind (not an inherited one) and, where the
 * list says who made it, was made by this person: a course grant reaches the chapters its creator may (CRS-035).
 */
function isAsked(grant: ListedGrant, input: AccessGrantInput, userId: string | undefined): boolean {
  const time = (value?: string | null) => (value ? Date.parse(value) : null);
  const target = (t: AccessGrantInput['target']) => JSON.stringify([t.type, t.groupId ?? null, t.userId ?? null]);
  return (
    grant.origin?.type !== 'course' &&
    (!grant.creatorId || grant.creatorId === userId) &&
    target(grant.target) === target(input.target) &&
    time(grant.validFrom) === time(input.validFrom) &&
    time(grant.validTo) === time(input.validTo)
  );
}

/** #679: a create whose outcome is not known: its key, and the grants that were there before it was first sent. */
export interface OpenGrant {
  key: IdempotencyKey;
  before: ReadonlySet<string> | undefined;
}

export type GrantResult =
  /** `already`: the entry was there before this form sent anything, so it was not added. */
  { result: 'added'; already: boolean } | { result: 'unknown' } | { result: 'failed'; error: unknown };

/** One create of a grant, with the reads that tell its outcome; `open` holds the creates without an answer. */
export async function createGrant({
  input,
  open,
  send,
  read,
  known,
  userId,
}: {
  input: AccessGrantInput;
  open: Map<string, OpenGrant>;
  send: (input: AccessGrantInput, options: RequestInit) => Promise<{ id: string }>;
  read: () => Promise<readonly ListedGrant[]>;
  /** The grants the page shows now; stands in when the read before a create fails. */
  known: readonly ListedGrant[] | undefined;
  userId: string | undefined;
}): Promise<GrantResult> {
  const request = JSON.stringify(input);
  const held = open.get(request);
  const attempt: OpenGrant = held ?? { key: createIdempotencyKey(), before: undefined };
  const post = () => send(input, { headers: { 'Idempotency-Key': attempt.key.keyFor(input) } });
  /** `id`: the entry the server answered with. */
  const added = (id?: string): GrantResult => {
    open.delete(request);
    return { result: 'added', already: !!id && !!attempt.before?.has(id) };
  };
  const unknown = (): GrantResult => {
    open.set(request, attempt);
    return { result: 'unknown' };
  };
  // CRS-042: the server answers a repeat like a new grant, so only the list tells them apart; the page's one may
  // be old (another tab, another owner) or never read.
  if (!held) {
    const there = await read().catch(() => known);
    attempt.before = there && new Set(there.map((g) => g.id));
  }
  try {
    let repeated = !!held;
    // #737: a repeat without a stored answer names the grant.
    let made: { id?: string } = await post().catch((error: unknown) => {
      const id = madeId(error);
      if (!id) throw error;
      repeated = true;
      return { id };
    });
    // A key sent before is answered with the grant made then, also one that was removed since.
    if (repeated) {
      // eslint-disable-next-line mish/no-dropped-rejection -- no list is the unknown outcome below
      const now = await read().catch(() => undefined);
      if (!now) return unknown();
      if (!now.some((g) => g.id === made.id)) {
        // Removed: once more, as a new create (a new key: never a third time).
        attempt.key.done();
        made = await post();
      }
    }
    return added(made.id);
  } catch (error) {
    attempt.key.failed(error);
    if (failureOutcome(error) !== 'unanswered') return { result: 'failed', error };
    // The list decides: the grant asked for, not there before, is the one of this create.
    // eslint-disable-next-line mish/no-dropped-rejection -- without the list the outcome is said to be unknown below
    const now = await read().catch(() => undefined);
    const { before } = attempt;
    return before && now?.some((g) => !before.has(g.id) && isAsked(g, input, userId)) ? added() : unknown();
  }
}
