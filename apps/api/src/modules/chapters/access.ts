import type { Filter } from 'mongodb';
import {
  ROLES,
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
 * Groups: there is no groups module in v1 M2 (courses and groups come with #120), so the caller's group membership is
 * unknown and a `group` grant never applies (fail closed); creating one is refused (GROUP_NOT_FOUND).
 */

/** CRS-003: inside [validFrom, validTo], bounds included, a missing bound = unbounded. */
export function grantActive(grant: Pick<AccessGrantDocument, 'validFrom' | 'validTo'>, now: Date): boolean {
  return (
    (grant.validFrom === null || grant.validFrom.getTime() <= now.getTime()) &&
    (grant.validTo === null || grant.validTo.getTime() >= now.getTime())
  );
}

/** CRS-002: the grant is for the caller personally or for every signed-in user, and active now. */
export function grantApplies(grant: AccessGrantDocument, principal: Principal, now: Date): boolean {
  const target =
    grant.target.type === 'all-authenticated' ||
    (grant.target.type === 'user' && grant.target.userId !== undefined && grant.target.userId === principal.sub);
  return target && grantActive(grant, now);
}

export function hasAccessGrant(doc: Pick<ChapterDocument, 'accessGrants'>, principal: Principal, now: Date): boolean {
  return doc.accessGrants.some((g) => grantApplies(g, principal, now));
}

/** The same condition as a query on the chapters collection. */
export function accessGrantFilter(principal: Principal, now: Date): Filter<ChapterDocument> {
  return {
    accessGrants: {
      $elemMatch: {
        $and: [
          { $or: [{ 'target.type': 'all-authenticated' }, { 'target.type': 'user', 'target.userId': principal.sub }] },
          { $or: [{ validFrom: null }, { validFrom: { $lte: now } }] },
          { $or: [{ validTo: null }, { validTo: { $gte: now } }] },
        ],
      },
    },
  } as Filter<ChapterDocument>;
}

/** The matrix facts of a loaded chapter (checkOrder step "load"). */
export function chapterFacts(doc: ChapterDocument, principal: Principal, now: Date): ResourceFacts {
  return {
    entity: doc,
    ownerId: doc.ownerId,
    conditions: {
      published: doc.state === 'published',
      draft: doc.state === 'draft',
      'access-grant': hasAccessGrant(doc, principal, now),
      'chapter-owner': doc.ownerId !== null && doc.ownerId === principal.sub,
    },
    audit: { type: 'chapter', id: doc._id, name: doc.name },
  };
}

/**
 * Turns the guard's pending conditions of a list into a query (fail closed: a condition this module cannot express
 * throws instead of being dropped). `null` = the caller may see nothing.
 */
export function readFilter(filter: PendingFilter, principal: Principal, now: Date): Filter<ChapterDocument> | null {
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
          return accessGrantFilter(principal, now);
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
 * the public API (`filterReadable`), which has no route and no guard.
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
