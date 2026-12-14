import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  decide,
  KIT_AUDIT,
  KIT_MATRIX,
  ProblemException,
  ROLES,
  type AuditLog,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { CoursesPublicApi } from '../courses';
import { idSchema } from './attempt';

/**
 * The group / course filter of listQuizResults and getQuizResultsOverview (PV-5, R87). Not getQuizStudyImpact: a
 * group the teacher composes would difference one student's reading out of it (R87 amendment, ADR 0008 R77).
 */
export const scopeQuerySchema = z.object({ groupId: idSchema.optional(), courseId: idSchema.optional() });
export type ScopeQuery = z.infer<typeof scopeQuerySchema>;

/** The matrix actions behind the filters (docs/security/permissions.yaml `result.filter-*`). */
export const FILTER_GROUP_ACTIONS = ['result.filter-group', 'result.filter-group-others'] as const;
export const FILTER_COURSE_ACTIONS = ['result.filter-course'] as const;

/**
 * The students a result filter narrows to (ADR 0009 R87, ASM-067, CRS-032). Runs AFTER the operation's own permission
 * (the guard: `quiz-owner` / admin, R49), so it can only narrow what the caller already sees. Its own decision is the
 * matrix's: `result.filter-group(-others)` on the group's owner (another teacher's group is 404, Q14 B, like a group
 * that does not exist), `result.filter-course` on the course's owners (another teacher's course 403: the course itself
 * is visible, Q10 A; one that does not exist 404). The filter actions are deliberately not in the operations' action
 * lists: there the guard would OR them with the read actions and a group owner could read what she does not own.
 *
 * `undefined` = no filter (nothing narrowed); otherwise the user ids whose results count – the current members (CRS-016)
 * of the group, the students of the course (its users and the current members of its groups, CRS-032), both together =
 * both at once. A course granted "to all signed-in" does not narrow.
 */
/**
 * An id that does not exist: a plain 404 without an audit record, as GroupLoader / CourseLoader answer one (nothing was
 * refused). A foreign group is the same 404 to the caller, but it is a refusal and is audited (`deny`).
 */
function missing(): never {
  throw new ProblemException({ code: 'NOT_FOUND' });
}

@Injectable()
export class ResultScope {
  constructor(
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    private readonly courses: CoursesPublicApi,
  ) {}

  async studentsOf(
    query: ScopeQuery,
    principal: Principal,
    operationId: string,
  ): Promise<readonly string[] | undefined> {
    let ids: Set<string> | undefined;
    const narrow = (next: readonly string[]) => {
      ids = ids === undefined ? new Set(next) : new Set(next.filter((id) => ids!.has(id)));
    };
    if (query.groupId !== undefined) {
      const entity = { type: 'group', id: query.groupId };
      this.gate(operationId, FILTER_GROUP_ACTIONS, principal, entity);
      const owner = await this.courses.groupOwnerOf(query.groupId);
      if (owner === null) missing();
      this.decide(operationId, FILTER_GROUP_ACTIONS, principal, {
        conditions: { 'group-owner': owner === principal.sub, 'not-group-owner': owner !== principal.sub },
        audit: entity,
      });
      // Read only after the decision; null now = deleted in between.
      const members = await this.courses.memberIdsOf(query.groupId, principal);
      if (members === null) missing();
      narrow(members);
    }
    if (query.courseId !== undefined) {
      const entity = { type: 'course', id: query.courseId };
      this.gate(operationId, FILTER_COURSE_ACTIONS, principal, entity);
      const owners = await this.courses.courseOwnersOf(query.courseId);
      if (owners === null) missing();
      this.decide(operationId, FILTER_COURSE_ACTIONS, principal, {
        conditions: { 'course-owner': owners.includes(principal.sub) },
        audit: entity,
      });
      const scope = await this.courses.studentScopeOfCourse(query.courseId);
      if (scope === null) missing();
      if (!scope.allAuthenticated) narrow(scope.userIds);
    }
    return ids === undefined ? undefined : [...ids].sort();
  }

  /**
   * The filter's role gate, before anything is looked up: a caller none of whose roles has an allow cell (a student) is
   * 403 whatever the id, so 404 / 403 cannot tell her which groups or courses exist.
   */
  private gate(
    operationId: string,
    actions: readonly string[],
    principal: Principal,
    entity: { type: string; id?: string },
  ): void {
    const cellFor = (action: string) => this.matrix.actions.get(action)?.cells;
    const any = actions.some((a) => ROLES.some((r) => principal.roles.has(r) && cellFor(a)?.[r]?.effect === 'allow'));
    if (!any) this.deny(operationId, actions, principal, 'NOT_PERMITTED', 'no filter cell for the caller', entity);
  }

  private decide(operationId: string, actions: readonly string[], principal: Principal, facts: ResourceFacts): void {
    const decision = decide(this.matrix, actions, principal, facts);
    if (!decision.ok)
      this.deny(operationId, actions, principal, decision.error.code, decision.error.reason, facts.audit!);
  }

  /** AUD-005: a refused filter is audited as the guard audits a refusal (the route's operation, the filter's actions). */
  private deny(
    operationId: string,
    actions: readonly string[],
    principal: Principal,
    code: 'NOT_FOUND' | 'NOT_PERMITTED' | 'ROLE_REQUIRED',
    reason: string,
    entity: { type: string; id?: string },
  ): never {
    this.audit.record({
      action: operationId,
      outcome: 'denied',
      userId: principal.sub,
      reason: `${code}: ${reason}`,
      permissions: [...actions],
      entity,
    });
    throw new ProblemException({ code: code === 'ROLE_REQUIRED' ? 'NOT_PERMITTED' : code });
  }
}
