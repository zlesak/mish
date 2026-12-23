import type { Filter } from 'mongodb';
import {
  decide,
  ROLES,
  type AppError,
  type PendingFilter,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import type { AccessGrantDocument, ChapterDocument } from './chapter';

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

/** CRS-003: inside [validFrom, validTo], bounds included, a missing bound = unbounded. */
export function grantActive(grant: Pick<AccessGrantDocument, 'validFrom' | 'validTo'>, now: Date): boolean {
  return (
    (grant.validFrom === null || grant.validFrom.getTime() <= now.getTime()) &&
    (grant.validTo === null || grant.validTo.getTime() >= now.getTime())
  );
}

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
  const { target } = grant;
  const applies =
    target.type === 'all-authenticated' ||
    (target.type === 'user' && target.userId !== undefined && target.userId === principal.sub) ||
    (target.type === 'group' && target.groupId !== undefined && groupIds.includes(target.groupId));
  return applies && grantActive(grant, now);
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
          {
            $or: [
              { 'target.type': 'all-authenticated' },
              { 'target.type': 'user', 'target.userId': principal.sub },
              { 'target.type': 'group', 'target.groupId': { $in: [...groupIds] } },
            ],
          },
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
  return !filter.unrestricted && filter.anyOf.some(({ when }) => when.includes('access-grant'));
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
 * Turns the guard's pending conditions of a list into a query (fail closed: a condition this module cannot express
 * throws instead of being dropped). `null` = the caller may see nothing.
 */
export function readFilter(
  filter: PendingFilter,
  principal: Principal,
  groupIds: readonly string[],
  now: Date,
): Filter<ChapterDocument> | null {
  if (filter.unrestricted) return {};
  const alternatives = filter.anyOf.map(({ when }) => {
    const clauses: Filter<ChapterDocument>[] = when.map((condition) => {
      switch (condition) {
        case 'published':
          return { state: 'published' };
        case 'draft':
          return { state: 'draft' };
        case 'owner':
          return { ownerId: principal.sub };
        case 'not-owner':
          // D6/AUTH-009: content without an owner counts as foreign.
          return { ownerId: { $ne: principal.sub } };
        case 'access-grant':
          return accessGrantFilter(principal, groupIds, now);
        // ADR 0010 R106: the same condition as `isEditor` (the history's images, #347, read through it).
        case 'chapter-editor':
          return { collaborators: { $elemMatch: { userId: principal.sub, right: 'edit' } } };
        case 'not-chapter-editor':
          return { collaborators: { $not: { $elemMatch: { userId: principal.sub, right: 'edit' } } } };
        default:
          throw new Error(`chapter lists cannot filter by condition ${condition}`);
      }
    });
    return clauses.length === 1 ? clauses[0]! : { $and: clauses };
  });
  if (alternatives.length === 0) return null;
  return alternatives.length === 1 ? alternatives[0]! : { $or: alternatives };
}

/**
 * The pending filter of an operation for a caller computed from the matrix, as the guard does for a list route; for
 * reads without a route of their own (`readableChapterFilter`, the history of `getChapterVersion`).
 */
export function pendingFilterFor(matrix: PermissionMatrix, operationId: string, principal: Principal): PendingFilter {
  const actions = matrix.operations.get(operationId);
  if (actions === undefined) throw new Error(`operation ${operationId} is not in the permission matrix`);
  const anyOf: { action: string; role: (typeof ROLES)[number]; when: readonly string[] }[] = [];
  for (const id of actions) {
    const action = matrix.actions.get(id);
    for (const role of ROLES) {
      const cell = action?.cells[role];
      if (!principal.roles.has(role) || cell?.effect !== 'allow') continue;
      if (cell.when.length === 0) return { unrestricted: true, anyOf: [] };
      anyOf.push({ action: id, role, when: cell.when });
    }
  }
  return { unrestricted: false, anyOf };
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
