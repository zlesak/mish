import type { Filter } from 'mongodb';
import {
  decide,
  type AppError,
  type PendingFilter,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import type { CourseDocument } from './course';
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

// ------------------------------------------------------------------------------------------------- courses (Po v1)

/**
 * Access to courses (matrix `course.*`, ADR 0009 R86 Q10 A, CRS-006, CRS-025). One definition of the conditions
 * `published`, `course-visible` and `course-owner` in two forms: `courseFacts` for one loaded course (guard) and
 * `courseReadFilter` as a query for listCourses (hidden courses left out of the elements and of `total`, never 403).
 *
 * `course-visible` = the caller may read at least one chapter of the course now (CRS-006). It depends on chapter access
 * (`chapters`, CourseChapterDirectory) and on the caller's groups, so both forms get it from the caller: the loader as
 * the boolean, the list as a clause over `chapterIds` built from the readable chapters among the candidates.
 */
export function courseFacts(doc: CourseDocument, principal: Principal, visible: boolean): ResourceFacts {
  return {
    entity: doc,
    conditions: {
      published: doc.state === 'published',
      'course-visible': visible,
      'course-owner': doc.ownerIds.includes(principal.sub),
    },
    audit: { type: 'course', id: doc._id, name: doc.name },
  };
}

/** A course write's permission, decided again on the course the write's transaction reads. */
export type CourseWriteCheck = (doc: CourseDocument) => AppError | null;

/** No cell of these actions depends on `course-visible`, so it is not computed. */
export function coursePermissionCheck(
  matrix: PermissionMatrix,
  action: 'course.grant-access' | 'course.delete',
  principal: Principal,
): CourseWriteCheck {
  return (doc) =>
    decide(matrix, [action], principal, courseFacts(doc, principal, false)).ok ? null : { code: 'NOT_PERMITTED' };
}

/** Whether the pending filter of a list uses `condition` (so the module must compute it). */
export function filterUses(filter: PendingFilter, condition: string): boolean {
  return !filter.unrestricted && filter.anyOf.some(({ when }) => when.includes(condition));
}

/**
 * The guard's pending conditions of listCourses as a query (fail closed on an unknown condition). `visible` is the
 * `course-visible` clause, required when the filter uses it. null = nothing.
 */
export function courseReadFilter(
  filter: PendingFilter,
  principal: Principal,
  visible: Filter<CourseDocument> | undefined,
): Filter<CourseDocument> | null {
  if (filter.unrestricted) return {};
  const alternatives = filter.anyOf.map(({ when }) => {
    const clauses: Filter<CourseDocument>[] = when.map((condition) => {
      switch (condition) {
        case 'published':
          return { state: 'published' };
        case 'course-owner':
          return { ownerIds: principal.sub };
        case 'course-visible':
          if (visible === undefined) throw new Error('course-visible needs the readable chapters');
          return visible;
        default:
          throw new Error(`course lists cannot filter by condition ${condition}`);
      }
    });
    return clauses.length === 1 ? clauses[0]! : { $and: clauses };
  });
  if (alternatives.length === 0) return null;
  return alternatives.length === 1 ? alternatives[0]! : { $or: alternatives };
}
