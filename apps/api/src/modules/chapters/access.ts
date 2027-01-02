import type { Filter } from 'mongodb';
import {
  decide,
  pendingFilterFor,
  type AppError,
  type PendingFilter,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { actionFilter } from '../../shared/action-filter';
import { compileFilter, filterUses } from '../../shared/compile-filter';
import { grantActive } from '../../shared/grant-input';
import type { AccessGrantDocument, AccessTarget, ChapterDocument } from './chapter';

/**
 * Read access to chapters (ADR 0003, D5, D7, ADR 0005 R35, CRS-001/002/003). One definition of the matrix condition
 * `access-grant` in two forms that must agree: `grantApplies` for one loaded chapter (detail, the guard's facts) and
 * `accessGrantFilter` as a Mongo query for lists (README "výpisy nevracejí 403"). `chapters.test.ts` ("NIT1: the two forms …")
 * checks them against each other on the same grants, to the millisecond at both bounds.
 *
 * Groups (v1.1, ADR 0007 R60, CRS-016): a `group` grant applies to the group's *current* members. Both forms take the
 * caller's group ids (`groupIds`), read from `courses` once per request (`GroupDirectory.groupIdsOf`, never cached across
 * requests, S6), so leaving a group ends access at the next request, in the detail and in every list alike. A caller
 * whose groups were not read (`[]`) gets no group grant (fail closed). Callers read them only when the answer can
 * depend on them (`filterNeedsGroups`: a list filtered by `access-grant`; `hasGroupGrant`: a chapter with a group grant).
 */

/**
 * CRS-002, CRS-016: the grant is for the caller personally, for a group the caller is a member of now (`groupIds`), or
 * for every signed-in user, and active now.
 */
export function grantApplies(
  grant: AccessGrantDocument,
  principal: Principal,
  groupIds: readonly string[],
  now: Date,
): boolean {
  return grantTargets(grant, principal, groupIds) && grantActive(grant, now);
}

/**
 * Whom a grant can be for: per kind of target, the field that names somebody and the values that mean the caller
 * (`null` = every signed-in user). The one place of the rule for its three forms below; a new kind does not compile
 * without a line here.
 */
function callerTargets(
  principal: Principal,
  groupIds: readonly string[],
): Record<AccessTarget['type'], { field: 'userId' | 'groupId'; values: string[] } | null> {
  return {
    'all-authenticated': null,
    user: { field: 'userId', values: [principal.sub] },
    group: { field: 'groupId', values: [...groupIds] },
  };
}

/** Whom the grant is for, whenever it holds: the caller, a group of theirs, or every signed-in user. */
export function grantTargets(
  { target }: AccessGrantDocument,
  principal: Principal,
  groupIds: readonly string[],
): boolean {
  const named = callerTargets(principal, groupIds)[target.type];
  if (named === null) return true;
  const value = named === undefined ? undefined : target[named.field];
  return value !== undefined && named.values.includes(value);
}

/** `grantTargets` as a condition on one element of `accessGrants`. */
export function grantTargetFilter(principal: Principal, groupIds: readonly string[]) {
  return {
    $or: Object.entries(callerTargets(principal, groupIds)).map(([type, named]) => ({
      'target.type': type,
      ...(named === null ? {} : { [`target.${named.field}`]: { $in: named.values } }),
    })),
  };
}

/** `grantTargets` as an aggregation expression over the variable `grant` (a projection of `accessGrants`). */
export function grantTargetExpression(grant: string, principal: Principal, groupIds: readonly string[]) {
  return {
    $or: Object.entries(callerTargets(principal, groupIds)).map(([type, named]) => ({
      $and: [
        { $eq: [`${grant}.target.type`, type] },
        ...(named === null ? [] : [{ $in: [`${grant}.target.${named.field}`, { $literal: named.values }] }]),
      ],
    })),
  };
}

export function hasAccessGrant(
  doc: Pick<ChapterDocument, 'accessGrants'>,
  principal: Principal,
  groupIds: readonly string[],
  now: Date,
): boolean {
  return doc.accessGrants.some((g) => grantApplies(g, principal, groupIds, now));
}

/** The same condition as a query on the chapters collection. */
export function accessGrantFilter(
  principal: Principal,
  groupIds: readonly string[],
  now: Date,
): Filter<ChapterDocument> {
  return {
    accessGrants: {
      $elemMatch: {
        $and: [
          grantTargetFilter(principal, groupIds),
          { $or: [{ validFrom: null }, { validFrom: { $lte: now } }] },
          { $or: [{ validTo: null }, { validTo: { $gte: now } }] },
        ],
      },
    },
  } as Filter<ChapterDocument>;
}

/** An active grant of the chapter to this group (CRS-047), whoever asks: always ANDed with a read filter. */
export function groupGrantFilter(groupId: string, now: Date): Filter<ChapterDocument> {
  return {
    accessGrants: {
      $elemMatch: {
        'target.type': 'group',
        'target.groupId': groupId,
        $and: [
          { $or: [{ validFrom: null }, { validFrom: { $lte: now } }] },
          { $or: [{ validTo: null }, { validTo: { $gte: now } }] },
        ],
      },
    },
  } as Filter<ChapterDocument>;
}

/** Whether a grant of the chapter can depend on group membership (else the loader need not read the groups). */
export function hasGroupGrant(doc: Pick<ChapterDocument, 'accessGrants'>): boolean {
  return doc.accessGrants.some((g) => g.target.type === 'group');
}

/** Whether a list's pending filter uses `access-grant` (else its query does not depend on group membership). */
export function filterNeedsGroups(filter: PendingFilter): boolean {
  return filterUses(filter, 'access-grant');
}

/** ADR 0010 R106: `sub` holds the right `edit` on the chapter (a co-author). */
export function isEditor(doc: Pick<ChapterDocument, 'collaborators'>, sub: string): boolean {
  return (doc.collaborators ?? []).some((c) => c.userId === sub && c.right === 'edit');
}

/** The matrix facts of a loaded chapter (checkOrder step "load"). */
export function chapterFacts(
  doc: ChapterAccessFields,
  principal: Principal,
  groupIds: readonly string[],
  now: Date,
): ResourceFacts {
  return {
    entity: doc,
    ownerId: doc.ownerId,
    conditions: {
      published: doc.state === 'published',
      draft: doc.state === 'draft',
      'access-grant': hasAccessGrant(doc, principal, groupIds, now),
      'chapter-owner': doc.ownerId !== null && doc.ownerId === principal.sub,
      // ADR 0010 R106 (#394): the caller is a co-author (right `edit`); never the owner too (R105).
      'chapter-editor': isEditor(doc, principal.sub),
      'not-chapter-editor': !isEditor(doc, principal.sub),
    },
    audit: { type: 'chapter', id: doc._id, name: doc.name },
  };
}

/** What the permission on a chapter is decided on: a write that only decides leaves the content in the database. */
export type ChapterAccessFields = Omit<ChapterDocument, 'content'>;
export type AccessCheck = (doc: ChapterAccessFields) => AppError | null;

/**
 * The guard's decision repeated on the chapter as a write's transaction reads it: for writes that are not versioned
 * (collaborators, T-B9-10; access grants), where an owner change between the guard and the write would otherwise let
 * the previous owner still hand out or take away access (R105). No condition used here depends on the caller's groups.
 */
export function permissionCheck(matrix: PermissionMatrix, action: string, principal: Principal): AccessCheck {
  return (doc) =>
    decide(matrix, [action], principal, chapterFacts(doc, principal, [], new Date())).ok
      ? null
      : { code: 'NOT_PERMITTED' };
}

/**
 * What the caller may join something of theirs to: a course (SRC-026, CRS-036) or a quiz (QZ-091). `all` = any chapter
 * (the admin, an unrestricted `course.edit-others`), `mine` = their own and shared ones (a cell of `course.edit-own`, a
 * teacher), `none` = nothing (a student). It narrows what is readable, it never widens it.
 */
export type Shareable = 'all' | 'mine' | 'none';

export function shareableBy(matrix: PermissionMatrix, principal: Principal): Shareable {
  if (actionFilter(matrix, 'course.edit-others', principal).unrestricted) return 'all';
  return actionFilter(matrix, 'course.edit-own', principal).anyOf.length > 0 ? 'mine' : 'none';
}

/** `mine` as a query: the chapter's owner, or a collaborator with `share` or `edit`. */
export function ownOrSharedFilter(sub: string): Filter<ChapterDocument> {
  return { $or: [{ ownerId: sub }, { 'collaborators.userId': sub }] };
}

type ChapterListCondition =
  'published' | 'draft' | 'owner' | 'not-owner' | 'access-grant' | 'chapter-editor' | 'not-chapter-editor';

/** The guard's pending conditions of a chapter list as a query (compileFilter). `null` = the caller may see nothing. */
export function readFilter(
  filter: PendingFilter,
  principal: Principal,
  groupIds: readonly string[],
  now: Date,
): Filter<ChapterDocument> | null {
  // ADR 0010 R106: the same condition as `isEditor` (the history's images, #347, read through it).
  const editor = { $elemMatch: { userId: principal.sub, right: 'edit' as const } };
  return compileFilter<ChapterDocument, ChapterListCondition>(filter, {
    published: () => ({ state: 'published' }),
    draft: () => ({ state: 'draft' }),
    owner: () => ({ ownerId: principal.sub }),
    // D6/AUTH-009: content without an owner counts as foreign.
    'not-owner': () => ({ ownerId: { $ne: principal.sub } }),
    'access-grant': () => accessGrantFilter(principal, groupIds, now),
    'chapter-editor': () => ({ collaborators: editor }),
    'not-chapter-editor': () => ({ collaborators: { $not: editor } }),
  });
}

/**
 * Which chapters a caller may read, as a list filter: the actions of `getChapter` (chapter.read-granted, read-own,
 * read-others) and nothing else, so every user-facing chapter read answers as the detail does (D7, R35, #374). The
 * operation `listChapters` also carries chapter.list-issues, whose admin cell has no condition; that action is the
 * `hasIssues=true` list alone (CH-039) and must not widen what anyone reads: an admin without the teacher role who owns
 * a draft or ungranted chapter does not read it.
 */
export function readableChapterFilter(matrix: PermissionMatrix, principal: Principal): PendingFilter {
  return pendingFilterFor(matrix, 'getChapter', principal);
}
