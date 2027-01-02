import type { ClientSession } from 'mongodb';
import { Injectable } from '@nestjs/common';
import type { Principal } from '@mish/service-kit';
import type { LossCount, LossTarget } from '../../shared/access-loss';
import type { GrantedGroup } from '../../shared/grant-group';
import { visibleTo } from './access';
import { CoursesService, type CourseStudentScope } from './courses.service';
import { GroupsService } from './groups.service';

export type { CourseStudentScope };

/**
 * Public API of `courses` for other modules (AR-03, ADR 0007 R60, ADR 0009 R87). `chapters` reads group membership for the access
 * condition `access-grant` (CRS-016: on every request, no cache across requests, S6) and checks the group of a new
 * chapter access grant. No authorization of its own beyond `grantableGroup` (the caller authorized its operation).
 */
export abstract class CoursesPublicApi {
  /** Ids of the groups `sub` is a member of now (index on memberIds). A deleted group has no members (CRS-020). */
  abstract groupIdsOf(sub: string): Promise<readonly string[]>;
  /**
   * Writes the group's document in the caller's transaction, so that transaction and deleteGroup conflict and whichever
   * comes second sees the first (CRS-020, as a course grant does). False = the group is gone. No authorization.
   */
  abstract holdGroup(groupId: string, session: ClientSession): Promise<boolean>;
  /**
   * The group a chapter may be granted to by `principal` (createChapterAccessGrant): it exists and the caller owns it,
   * or the caller is an admin (CRS-019). null otherwise, so a foreign group looks like a missing one.
   */
  abstract grantableGroup(principal: Principal, groupId: string): Promise<{ id: string; name: string } | null>;
  /**
   * id → name and owner of the groups among `ids` that exist, of any owner: for the grants of a chapter the caller may
   * manage (listChapterAccessGrants, CRS-019), which the caller authorized. Never the members or the code.
   */
  abstract grantedGroups(ids: readonly string[]): Promise<ReadonlyMap<string, GrantedGroup>>;
  /**
   * Those of `ids` that exist and `principal` owns (an admin: every one that exists), the rule of `grantableGroup` for
   * many groups in one read: a foreign group is left out like a missing one (CRS-019).
   */
  abstract visibleGroupIds(principal: Principal, ids: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * The current members of a group `viewer` may see (own group; an admin any), for the result filter by group (PV-5,
   * R87, CRS-016); null = no such group or another teacher's (Q14 B: the caller answers 404).
   */
  abstract memberIdsOf(groupId: string, viewer: Principal): Promise<readonly string[] | null>;
  /**
   * The students a course is for (CRS-032, PV-5 result filter by course): users of its user grants and the current
   * members of its group grants; `allAuthenticated` when a grant is "to all signed-in" (the filter does not narrow).
   * null = no such course. No authorization: the caller checked `result.filter-course` (course owner / admin, R87).
   */
  abstract studentScopeOfCourse(courseId: string): Promise<CourseStudentScope | null>;
  /**
   * The owner of a group: the fact `group-owner` / `not-group-owner` of `result.filter-group(-others)` (PV-5, R87), so
   * the matrix decides the filter, not this module. null = no such group. No authorization (the caller decides).
   */
  abstract groupOwnerOf(groupId: string): Promise<string | null>;
  /**
   * How many students the targets of a change are (CRS-048, CRS-049): group members and users, each once. Counts only,
   * of any group, so no authorization of its own (the caller authorized its operation).
   */
  abstract countLosing(targets: readonly LossTarget[]): Promise<LossCount>;
  /** id → name of the courses among `ids`, for a teacher or an admin, who see every course (CRS-025). */
  abstract courseNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /** Those of `ids` that are courses still in draft. */
  abstract draftCourseIds(ids: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * The owners of a course: the fact `course-owner` of `result.filter-course` (PV-5, R87 narrowed 13. 12.). null = no
   * such course. No authorization (the caller decides).
   */
  abstract courseOwnersOf(courseId: string): Promise<readonly string[] | null>;
}

@Injectable()
export class CoursesPublicApiImpl extends CoursesPublicApi {
  constructor(
    private readonly groups: GroupsService,
    private readonly courses: CoursesService,
  ) {
    super();
  }

  holdGroup(groupId: string, session: ClientSession): Promise<boolean> {
    return this.groups.holdForGrant(groupId, session);
  }

  async memberIdsOf(groupId: string, viewer: Principal): Promise<readonly string[] | null> {
    const doc = await this.groups.get(groupId);
    return doc === null || !visibleTo(doc, viewer) ? null : [...doc.memberIds];
  }

  studentScopeOfCourse(courseId: string): Promise<CourseStudentScope | null> {
    return this.courses.studentScope(courseId);
  }

  async groupOwnerOf(groupId: string): Promise<string | null> {
    return (await this.groups.get(groupId))?.ownerId ?? null;
  }

  async courseOwnersOf(courseId: string): Promise<readonly string[] | null> {
    const doc = await this.courses.collection.findOne({ _id: { $eq: courseId } }, { projection: { ownerIds: 1 } });
    return doc === null ? null : [...doc.ownerIds];
  }

  countLosing(targets: readonly LossTarget[]): Promise<LossCount> {
    return this.groups.countLosing(targets);
  }

  async courseNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0) return new Map();
    const docs = await this.courses.collection.find({ _id: { $in: [...ids] } }, { projection: { name: 1 } }).toArray();
    return new Map(docs.map((d) => [d._id, d.name]));
  }

  async draftCourseIds(ids: readonly string[]): Promise<ReadonlySet<string>> {
    if (ids.length === 0) return new Set();
    const docs = await this.courses.collection
      .find({ _id: { $in: [...ids] }, state: 'draft' }, { projection: { _id: 1 } })
      .toArray();
    return new Set(docs.map((d) => d._id));
  }

  groupIdsOf(sub: string): Promise<readonly string[]> {
    return this.groups.groupIdsOf(sub);
  }

  async grantableGroup(principal: Principal, groupId: string): Promise<{ id: string; name: string } | null> {
    const doc = await this.groups.get(groupId);
    return doc === null || !visibleTo(doc, principal) ? null : { id: doc._id, name: doc.name };
  }

  grantedGroups(ids: readonly string[]): Promise<ReadonlyMap<string, GrantedGroup>> {
    return this.groups.granted(ids);
  }

  async visibleGroupIds(principal: Principal, ids: readonly string[]): Promise<ReadonlySet<string>> {
    const found = await this.groups.granted(ids);
    return new Set([...found].filter(([, group]) => visibleTo(group, principal)).map(([id]) => id));
  }
}
