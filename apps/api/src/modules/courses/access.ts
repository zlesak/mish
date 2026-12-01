import type { Filter } from 'mongodb';
import type { PendingFilter, Principal, ResourceFacts } from '@mish/service-kit';
import type { GroupDocument } from './group';

/**
 * Access to groups (matrix `group.*`, ADR 0007 R61 Q14 B, CRS-014, CRS-019). One definition of `group-owner` in two
 * forms: `groupFacts` for one loaded group (guard) and `readFilter` as a query for listGroups (foreign groups left out
 * of the elements and of `total`, never 403).
 *
 * Visibility (CRS-019): a teacher knows only their own groups. `visibleTo` is the load step's rule: a group a teacher
 * does not own is not loaded at all, so every operation on it (detail, update, members, code, delete) answers 404 like
 * a group that does not exist. The matrix says the same for reading (`group.read-others` teacher deny 404); for the
 * writes, whose action (`group.edit`, `group.delete`) has no denyAs 404, the load step is what keeps CRS-019 true.
 */
export function visibleTo(doc: Pick<GroupDocument, 'ownerId'>, principal: Principal): boolean {
  return principal.roles.has('admin') || doc.ownerId === principal.sub;
}

/** The matrix facts of a loaded group (checkOrder step "load"). */
export function groupFacts(doc: GroupDocument, principal: Principal): ResourceFacts {
  return {
    entity: doc,
    ownerId: doc.ownerId,
    conditions: {
      'group-owner': doc.ownerId === principal.sub,
      // A write-step condition (permissions.yaml `group-manual`: 409 GROUP_SYNCED): the guard sees it true and the
      // service refuses a `moodle` group itself, so the answer is 409, not 403.
      'group-manual': true,
    },
    audit: { type: 'group', id: doc._id, name: doc.name },
  };
}

/** The guard's pending conditions of listGroups as a query (fail closed on an unknown condition). null = nothing. */
export function readFilter(filter: PendingFilter, principal: Principal): Filter<GroupDocument> | null {
  if (filter.unrestricted) return {};
  const alternatives = filter.anyOf.map(({ when }) => {
    const clauses: Filter<GroupDocument>[] = when.map((condition) => {
      switch (condition) {
        case 'group-owner':
          return { ownerId: principal.sub };
        case 'group-manual':
          return { source: 'manual' };
        default:
          throw new Error(`group lists cannot filter by condition ${condition}`);
      }
    });
    return clauses.length === 1 ? clauses[0]! : { $and: clauses };
  });
  if (alternatives.length === 0) return null;
  return alternatives.length === 1 ? alternatives[0]! : { $or: alternatives };
}
