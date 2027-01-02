import { Inject, Injectable } from '@nestjs/common';
import { ObjectId, type ClientSession, type Collection, type Filter, type MongoClient, type Sort } from 'mongodb';
import {
  DomainEventPublisher,
  err,
  KIT_AUDIT,
  KIT_MATRIX,
  KIT_MONGO,
  ok,
  type AppError,
  type AuditLog,
  type PendingFilter,
  type PermissionMatrix,
  type Principal,
  type Result,
  noteIdempotentWrite,
  transact,
  TransactionAbort,
  lastSave,
  versionProblem,
} from '@mish/service-kit';
import { lossFrom, planLoss } from '../../shared/access-loss';
import { listSort } from '../../shared/list-query';
import { actionFilter } from '../../shared/action-filter';
import { filterUses } from '../../shared/compile-filter';
import { otherGroupOwners } from '../../shared/grant-group';
import { grantActive, parseGrantInput, sameGrant, type AccessGrantInput } from '../../shared/grant-input';
import { literalRegex } from '../../shared/query-text';
import { UsersPublicApi } from '../users';
import { courseReadFilter, visibleTo, type CourseWriteCheck } from './access';
import {
  COURSE_OWNERS_COLLECTION,
  courseNameKey,
  COURSES_COLLECTION,
  MAX_COURSE_GRANTS,
  MAX_COURSES_PER_OWNER,
  toCourseView,
  toGrantView,
  type GrantNames,
  type CourseChapterView,
  type CourseDocument,
  type CourseGrantDocument,
  type CourseGrantView,
  type CourseImpactView,
  type CourseInput,
  type CourseListQuery,
  type CourseOwnerView,
  type CourseUpdate,
  type CourseView,
} from './course';
import { GroupsService } from './groups.service';
import { CourseChapterDirectory, type CourseChapterFacts } from './ports';

const EVENT_VERSION = 1;
const COURSE_LIMIT_REACHED: AppError = { code: 'COURSE_LIMIT_REACHED', params: { maxCourses: MAX_COURSES_PER_OWNER } };

/**
 * Whether the answer about `doc` names its owners (`owners`, CRS-033): the caller may manage them
 * (`course.manage-owners`), decided by the controller on the matrix over the course as the answer shows it.
 */
export type OwnersShown = (doc: CourseDocument) => boolean;
const NO_OWNERS: OwnersShown = () => false;

/** What students a course is for (CRS-032): its grants' users and the current members of its grants' groups. */
export interface CourseStudentScope {
  /** A grant "to all signed-in users": the course does not narrow a result filter (CRS-032). */
  readonly allAuthenticated: boolean;
  /** Users of user grants and current members of group grants, each once, sorted. */
  readonly userIds: readonly string[];
}

/** GroupJoinResult's `chapters` and `courses` maxItems (course.yaml). */
const MAX_OPENED = 100;

export interface GroupOpening {
  readonly ownerName: string | null;
  readonly chapters: readonly { readonly id: string; readonly name: string }[] | null;
  readonly courses: readonly { readonly id: string; readonly name: string }[] | null;
}

/** Both grants reach the same chapters whatever happens to them: two admins', or the same teacher's (CRS-035). */
const sameReach = (a: CourseGrantDocument, b: CourseGrantDocument): boolean =>
  a.createdByAdmin === b.createdByAdmin && (a.createdByAdmin || a.creatorId === b.creatorId);

/**
 * Courses (course.yaml `/courses/**`, ADR 0009 R85, R86). Authorization happened in the guard (matrix `course.*`, the
 * loader feeds published, course-visible and course-owner); domain rules come here, after it (AUTH-021). Every write
 * that changes what chapters inherit publishes its event in the same transaction (outbox), ordered by the course's
 * `revision`; `chapters` writes the inherited grants out (course-grants.consumer.ts there).
 */
@Injectable()
export class CoursesService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
    private readonly events: DomainEventPublisher,
    private readonly users: UsersPublicApi,
    private readonly chapters: CourseChapterDirectory,
    private readonly groups: GroupsService,
  ) {}

  get collection(): Collection<CourseDocument> {
    return this.mongo.db().collection<CourseDocument>(COURSES_COLLECTION);
  }

  get(id: string): Promise<CourseDocument | null> {
    return this.collection.findOne({ _id: id });
  }

  /** The chapters among `ids` the caller may read now (CRS-006, CRS-016: the caller's groups on this request). */
  readable(principal: Principal, ids: readonly string[]): Promise<ReadonlySet<string>> {
    if (ids.length === 0) return Promise.resolve(new Set());
    return this.chapters.readableChapterIds(principal, [...new Set(ids)], () => this.groups.groupIdsOf(principal.sub));
  }

  // ------------------------------------------------------------------------------------------------------- reading

  /**
   * joinGroup's answer besides the group itself (CRS-047): its owner's name and what the group opened to the caller –
   * only what they may read now. Courses are those granted to the group with at least one readable chapter.
   */
  async groupOpening(principal: Principal, groupId: string): Promise<GroupOpening> {
    const group = await this.groups.get(groupId);
    const now = new Date();
    const courses = await this.collection
      .find(
        {
          state: 'published',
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
        } as Filter<CourseDocument>,
        { projection: { name: 1, chapterIds: 1 } },
      )
      .sort({ nameKey: 1, _id: 1 })
      .toArray();
    const readable = await this.readable(
      principal,
      courses.flatMap((c) => c.chapterIds),
    );
    return {
      ownerName: group === null ? null : await this.users.displayName(group.ownerId),
      chapters: await this.chapters.openedToGroup(
        principal,
        groupId,
        () => this.groups.groupIdsOf(principal.sub),
        MAX_OPENED,
      ),
      courses: courses
        .filter((c) => c.chapterIds.some((id) => readable.has(id)))
        .slice(0, MAX_OPENED)
        .map((c) => ({ id: c._id, name: c.name })),
    };
  }

  /**
   * listCourses (CRS-025, CRS-030): the matrix filter (a student: published courses with a readable chapter; a teacher
   * and the admin: all, Q10 A) and the narrowing filters `mine`, `visible`, `chapterId`, `name`, `searchText` and
   * `state` (#449) are one query, so `total` agrees. No narrowing filter widens the matrix filter: a student's `state`
   * or `searchText` never reaches a draft or a course without a readable chapter. `course-visible` as a query: the
   * readable chapters among those of the published candidates.
   */
  async list(
    query: CourseListQuery,
    filter: PendingFilter,
    principal: Principal,
  ): Promise<{ total: number; page: number; elements: CourseView[] }> {
    const base: Filter<CourseDocument>[] = [];
    // `name` and `searchText` (#449, the listing's search box) both match the name; both given = both apply (AND), as
    // listChapters. Literal (escaped) text against the normalized key: no regex of the caller's, no ReDoS (SRC-002).
    for (const text of [query.name, query.searchText]) {
      const key = text === undefined ? '' : courseNameKey(text);
      if (key) base.push({ nameKey: { $regex: literalRegex(key) } });
    }
    // #449: Stav narrows only. It is ANDed with the access filter below, so a student's `draft` is an empty page.
    if (query.state !== undefined) base.push({ state: query.state });
    if (query.mine) base.push({ ownerIds: principal.sub });
    if (query.ownerId !== undefined) base.push({ ownerIds: { $in: query.ownerId } });
    if (query.chapterId !== undefined) {
      // Only a chapter the caller may read narrows the list: else a student would learn which visible course holds a
      // chapter she cannot read (DEVCR-PV-3 MINOR-3). A teacher and the admin read every chapter (R35).
      if (!(await this.readable(principal, [query.chapterId])).has(query.chapterId))
        return { total: 0, page: query.page, elements: [] };
      base.push({ chapterIds: query.chapterId });
    }
    let visible: Filter<CourseDocument> | undefined;
    if (query.visible || filterUses(filter, 'course-visible')) {
      const candidates = (await this.collection.distinct('chapterIds', {
        $and: [...base, { state: 'published' }],
      })) as string[];
      visible = { chapterIds: { $in: [...(await this.readable(principal, candidates))] } };
    }
    const access = courseReadFilter(filter, principal, visible);
    if (access === null) return { total: 0, page: query.page, elements: [] };
    const and: Filter<CourseDocument>[] = [access, ...base];
    if (query.visible) and.push({ state: 'published' }, visible!);
    const where: Filter<CourseDocument> = { $and: and };
    const sort: Sort = listSort(query);
    const [docs, total] = await Promise.all([
      this.collection
        .find(where)
        .sort(sort)
        .skip(query.page * query.size)
        .limit(query.size)
        .toArray(),
      this.collection.countDocuments(where),
    ]);
    const readable = await this.readable(
      principal,
      docs.flatMap((d) => d.chapterIds),
    );
    return { total, page: query.page, elements: docs.map((d) => toCourseView(d, readable)) };
  }

  /**
   * getCourse and the answer of every write: the course with `chapters` in course order – only chapters the caller may
   * read now (CRS-006; a teacher and the admin read every chapter, R35), each with its name and state; for a teacher
   * and the admin also the course owners whose course grants reach it (`grantingOwnerIds`, ADR 0010 R100, CRS-038:
   * they own it or have a right to it; empty = only an admin's grant reaches it). With `withOwners` (the
   * caller may manage the owners, CRS-033, #431) also `owners`: every owner in `ownerIds` order with the display name
   * (`users`, the last sign-in), null for an owner who never signed in or was erased (#110) – never left out.
   */
  async detail(
    doc: CourseDocument,
    principal: Principal,
    known?: ReadonlySet<string>,
    withOwners = false,
  ): Promise<CourseView> {
    const [readable, facts, owners] = await Promise.all([
      known ?? this.readable(principal, doc.chapterIds),
      // CRS-045: the chapters' grants are for the editor, so only for those who may edit the course.
      this.chapters.chapterFacts(doc.chapterIds, withOwners),
      withOwners ? this.ownerViews(doc.ownerIds) : undefined,
    ]);
    const now = new Date();
    const staff = principal.roles.has('teacher') || principal.roles.has('admin');
    const chapters = doc.chapterIds.flatMap((id): CourseChapterView[] => {
      const f = facts.get(id);
      if (f === undefined || !readable.has(id)) return [];
      return [
        {
          chapterId: id,
          name: f.name,
          state: f.state,
          accessible: true,
          ...(f.grants === undefined
            ? {}
            : { otherAccess: f.grants.some((g) => g.courseId !== doc._id && grantActive(g, now)) }),
          ...(staff ? { grantingOwnerIds: doc.ownerIds.filter((o) => reachedBy(o, f)) } : {}),
        },
      ];
    });
    const shown = new Set(chapters.map((c) => c.chapterId));
    return toCourseView(doc, shown, chapters, owners);
  }

  /**
   * getCourseImpact (CRS-048): what students lose when the course is deleted, or `chapterId` leaves it: the students who
   * open a published chapter through this course now and through nothing else. Counts only.
   */
  async impact(doc: CourseDocument, chapterId?: string): Promise<Result<CourseImpactView, AppError>> {
    if (chapterId !== undefined && !doc.chapterIds.includes(chapterId)) return err({ code: 'NOT_FOUND' });
    const ids = chapterId === undefined ? doc.chapterIds : [chapterId];
    const facts = await this.chapters.chapterFacts(ids, true);
    const published = ids.filter((id) => facts.get(id)?.state === 'published');
    const plan = planLoss(
      published.map((id) => {
        const grants = facts.get(id)!.grants ?? [];
        return {
          lost: grants.filter((g) => g.courseId === doc._id),
          kept: grants.filter((g) => g.courseId !== doc._id),
        };
      }),
      new Date(),
    );
    const count = await this.groups.countLosing(plan.targets);
    return ok({
      students: count.students,
      everyone: plan.everyone.size > 0,
      from: lossFrom(plan, count.students),
      chapters: published.flatMap((id, key) => {
        const students = count.perKey.get(key) ?? 0;
        const everyone = plan.everyone.has(key);
        return students === 0 && !everyone ? [] : [{ chapterId: id, students, everyone }];
      }),
    });
  }

  /** The owners with their display names only (CRS-033, like `userName` of a chapter grant, CRS-022). */
  private async ownerViews(ownerIds: readonly string[]): Promise<CourseOwnerView[]> {
    const names = ownerIds.length === 0 ? new Map<string, string>() : await this.users.displayNames(ownerIds);
    return ownerIds.map((id) => ({ id, name: names.get(id) ?? null }));
  }

  /**
   * listCourseAccessGrants: each grant with the course's chapters it does not reach (CRS-039), the teacher who gave it
   * (CRS-044) and whom it is for (CRS-019).
   */
  async listGrants(doc: CourseDocument, principal: Principal): Promise<CourseGrantView[]> {
    const [facts, names] = await Promise.all([
      this.chapters.chapterFacts(doc.chapterIds),
      this.grantNames(doc.accessGrants, principal.sub),
    ]);
    return doc.accessGrants.map((g) => toGrantView(doc._id, g, unreached(g, doc.chapterIds, facts), names));
  }

  /**
   * The names of the grants' views, one read of groups and one of users: the teachers who gave them (CRS-044; an admin
   * is not named), the students and the owners of others' groups (CRS-019; only who manages the course gets here).
   */
  private async grantNames(grants: readonly CourseGrantDocument[], viewer: string): Promise<GrantNames> {
    const groups = await this.groups.granted(
      grants.flatMap((g) => (g.target.type === 'group' && g.target.groupId ? [g.target.groupId] : [])),
    );
    const ids = [
      ...grants.filter((g) => !g.createdByAdmin).map((g) => g.creatorId),
      ...grants.flatMap((g) => (g.target.type === 'user' && g.target.userId ? [g.target.userId] : [])),
      ...otherGroupOwners(groups, viewer),
    ];
    const names = ids.length === 0 ? new Map<string, string>() : await this.users.displayNames(ids);
    return { names, groups, viewer };
  }

  // -------------------------------------------------------------------------------------------------------- writes

  /**
   * createCourse: a draft, the caller its first owner, version and revision 1, CourseChaptersChanged in the same
   * transaction. CRS-031: at most MAX_COURSES_PER_OWNER courses per owner, counted in a transaction that first writes
   * the owner's document, so concurrent creations of one owner never pass the bound together.
   */
  async create(
    input: CourseInput,
    principal: Principal,
    ownersShown: OwnersShown = NO_OWNERS,
  ): Promise<Result<CourseView, AppError>> {
    const fields = cleanInput(input);
    if (!fields.ok) return fields;
    const chapterIds = await this.checkChapters(principal, input.chapterIds, []);
    if (!chapterIds.ok) return chapterIds;
    const now = new Date();
    const creatorName = await this.users.displayName(principal.sub);
    const doc: CourseDocument = {
      _id: new ObjectId().toHexString(),
      ...fields.value,
      state: 'draft',
      ownerIds: [principal.sub],
      chapterIds: chapterIds.value,
      accessGrants: [],
      creatorId: principal.sub,
      creatorName,
      creatorNameKey: courseNameKey(creatorName ?? ''),
      created: now,
      updated: now,
      version: 1,
      revision: 1,
    };
    const created = await transact(this.mongo, async (session) => {
      await this.reserveOwners(session, [principal.sub], undefined);
      await this.collection.insertOne(doc, { session });
      await noteIdempotentWrite(session, { id: doc._id });
      await this.publishChaptersChanged(session, doc);
    });
    if (!created.ok) return created;
    this.audited('course.create', doc);
    return ok(await this.detail(doc, principal, undefined, ownersShown(doc)));
  }

  /**
   * updateCourse over the expected version (409 VERSION_CONFLICT). `ownerIds` (absent = unchanged) changes only with
   * `course.manage-owners` (the caller checked it, `mayManageOwners`); a new owner must be a known teacher (422
   * OWNER_NOT_TEACHER) with room for one more course (CRS-031). A newly added chapter must exist and be readable by the
   * caller (422 CHAPTER_NOT_FOUND) and be hers or shared with her (422 CHAPTER_NOT_SHARED, CRS-036); a chapter already
   * in the course that was deleted since is dropped. A change of the chapters or the owners publishes
   * CourseChaptersChanged (CRS-027).
   */
  async update(
    current: CourseDocument,
    input: CourseUpdate,
    principal: Principal,
    mayManageOwners: boolean,
    ownersShown: OwnersShown = NO_OWNERS,
  ): Promise<Result<CourseView, AppError>> {
    const fields = cleanInput(input);
    if (!fields.ok) return fields;
    const ownerIds = input.ownerIds === undefined ? current.ownerIds : [...new Set(input.ownerIds)];
    const ownersChanged = !sameSet(ownerIds, current.ownerIds);
    if (ownersChanged && !mayManageOwners) return err({ code: 'NOT_PERMITTED' });
    const added = ownerIds.filter((o) => !current.ownerIds.includes(o));
    const notTeachers: { pointer: string; code: string }[] = [];
    for (const owner of added) {
      if (!(await this.users.isTeacher(owner)))
        notTeachers.push({ pointer: `/ownerIds/${ownerIds.indexOf(owner)}`, code: 'OWNER_NOT_TEACHER' });
    }
    if (notTeachers.length > 0) return err({ code: 'VALIDATION_FAILED', errors: notTeachers });
    const chapterIds = await this.checkChapters(principal, input.chapterIds, current.chapterIds);
    if (!chapterIds.ok) return chapterIds;
    // The guard and the checks above read `current`: a request over another version (even a newer one, the owners
    // changed in between) is never written on them.
    if (input.version !== current.version) return err(await this.whyNot(current._id));
    const layoutChanged = ownersChanged || !sameOrder(chapterIds.value, current.chapterIds);
    // A handover alone is not a change of the course: `updated` stays (the version moves).
    const handover =
      ownersChanged &&
      fields.value.name === current.name &&
      fields.value.description === current.description &&
      (input.state ?? current.state) === current.state &&
      sameOrder(chapterIds.value, current.chapterIds);
    const updated = await transact(this.mongo, async (session) => {
      await this.reserveOwners(session, added, current._id);
      const written = await this.collection.findOneAndUpdate(
        { _id: current._id, version: input.version },
        {
          $set: {
            ...fields.value,
            state: input.state ?? current.state,
            ownerIds,
            chapterIds: chapterIds.value,
            ...(handover ? {} : { updated: new Date() }),
            ...lastSave(input.version + 1),
          },
          $inc: { version: 1, revision: layoutChanged ? 1 : 0 },
        },
        { returnDocument: 'after', session },
      );
      if (written === null) throw new TransactionAbort(await this.whyNot(current._id, session));
      if (layoutChanged) await this.publishChaptersChanged(session, written);
      return written;
    });
    if (!updated.ok) return updated;
    const after = updated.value;
    this.audited('course.update', after);
    if (ownersChanged) this.audited('course.owners', after);
    return ok(await this.detail(after, principal, undefined, ownersShown(after)));
  }

  /**
   * deleteCourse (CRS-028): the course goes; CourseDeleted (version = revision + 1, the tombstone) in the same
   * transaction, so `chapters` removes every inherited grant of it and ignores its late events. Chapters stay.
   */
  async delete(current: CourseDocument, check: CourseWriteCheck): Promise<Result<void, AppError>> {
    const removed = await transact(this.mongo, async (session) => {
      await this.requireAllowed(current._id, check, session);
      const doc = await this.collection.findOneAndDelete({ _id: current._id }, { session });
      if (doc === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
      await this.events.publish(session, {
        type: 'CourseDeleted',
        version: EVENT_VERSION,
        aggregate: { type: 'course', id: doc._id },
        data: { courseId: doc._id, version: doc.revision + 1 },
      });
      return doc;
    });
    if (!removed.ok) return this.refused('course.delete', 'course.delete', current, removed.error);
    this.audited('course.delete', removed.value);
    return ok(undefined);
  }

  /**
   * createCourseAccessGrant (CRS-005, CRS-035): the target as for a chapter grant – a user needs `userId`, a group must
   * be one the caller owns (an admin: any, CRS-019) else 422 GROUP_NOT_FOUND, `validTo` after `validFrom`. An admin's
   * grant reaches every chapter of the course (`createdByAdmin`), a teacher's only the chapters she owns or has a right
   * to (ADR 0010 R100; Q13 no) – `chapters` applies that when it writes the grant out; the answer names the others
   * (`unreachedChapterIds`, CRS-039). CourseAccessGranted in the same transaction, which also decides the permission
   * again (`check`) and writes the group's document, so a grant and the group's deletion cannot pass each other
   * (CRS-020). A grant of the same access and reach the course already holds (CRS-042) is answered as stored: no write,
   * no event, no audit record. Two teachers' grants reach different chapters (CRS-035), so they stay two.
   */
  async createGrant(
    doc: CourseDocument,
    input: AccessGrantInput,
    principal: Principal,
    check: CourseWriteCheck,
  ): Promise<Result<CourseGrantView, AppError>> {
    const parsed = await parseGrantInput(input, async (id) => {
      const group = await this.groups.get(id);
      return group !== null && visibleTo(group, principal) ? { id: group._id } : null;
    });
    if (!parsed.ok) return parsed;
    const { target, group, validFrom, validTo } = parsed.value;
    const groupId = group?.id ?? null;
    const grant: CourseGrantDocument = {
      id: new ObjectId().toHexString(),
      target,
      validFrom,
      validTo,
      creatorId: principal.sub,
      createdByAdmin: principal.roles.has('admin'),
      created: new Date(),
    };
    let stored = grant;
    const added = await transact(this.mongo, async (session) => {
      const before = await this.requireAllowed(doc._id, check, session);
      if (groupId !== null && !(await this.groups.holdForGrant(groupId, session))) {
        throw new TransactionAbort({
          code: 'VALIDATION_FAILED',
          errors: [{ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' }],
        });
      }
      const existing = before.accessGrants.find((held) => sameGrant(held, grant) && sameReach(held, grant));
      stored = existing ?? grant;
      if (existing !== undefined) return before;
      const written = await this.collection.findOneAndUpdate(
        { _id: doc._id, [`accessGrants.${MAX_COURSE_GRANTS - 1}`]: { $exists: false } },
        { $push: { accessGrants: grant }, $inc: { revision: 1 } },
        { returnDocument: 'after', session },
      );
      if (written === null) {
        throw new TransactionAbort({
          code: 'VALIDATION_FAILED',
          errors: [{ pointer: '', code: 'ACCESS_GRANT_LIMIT', params: { max: MAX_COURSE_GRANTS } }],
        });
      }
      // docs/events.md: ids, the target, the interval and the course's chapters and owners; never names.
      await this.events.publish(session, {
        type: 'CourseAccessGranted',
        version: EVENT_VERSION,
        aggregate: { type: 'course', id: written._id },
        data: {
          courseId: written._id,
          grantId: grant.id,
          target,
          validFrom: grant.validFrom?.toISOString() ?? null,
          validTo: grant.validTo?.toISOString() ?? null,
          chapterIds: written.chapterIds,
          ownerIds: written.ownerIds,
          createdByAdmin: grant.createdByAdmin,
          creatorId: grant.creatorId,
          version: written.revision,
        },
      });
      await noteIdempotentWrite(session, { id: grant.id });
      return written;
    });
    if (!added.ok) return this.refused('course.grant', 'course.grant-access', doc, added.error);
    const after = added.value;
    if (stored === grant) {
      this.audit.record({
        action: 'course.grant',
        outcome: 'success',
        entity: { type: 'course', id: after._id, name: after.name },
      });
    }
    const facts = await this.chapters.chapterFacts(after.chapterIds);
    const names = await this.grantNames([stored], principal.sub);
    return ok(toGrantView(after._id, stored, unreached(stored, after.chapterIds, facts), names));
  }

  /** deleteCourseAccessGrant (CRS-028): the grant and every grant inherited from it go (CourseAccessRevoked). */
  async deleteGrant(doc: CourseDocument, grantId: string, check: CourseWriteCheck): Promise<Result<void, AppError>> {
    const revoked = await transact(this.mongo, async (session) => {
      await this.requireAllowed(doc._id, check, session);
      const written = await this.collection.findOneAndUpdate(
        { _id: doc._id, 'accessGrants.id': grantId },
        { $pull: { accessGrants: { id: grantId } }, $inc: { revision: 1 } },
        { returnDocument: 'after', session },
      );
      if (written === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
      await this.events.publish(session, {
        type: 'CourseAccessRevoked',
        version: EVENT_VERSION,
        aggregate: { type: 'course', id: doc._id },
        data: { courseId: doc._id, grantId, version: written.revision },
      });
      return written;
    });
    if (!revoked.ok) return this.refused('course.revoke', 'course.grant-access', doc, revoked.error);
    const after = revoked.value;
    this.audit.record({
      action: 'course.revoke',
      outcome: 'success',
      entity: { type: 'course', id: doc._id, name: after.name },
    });
    return ok(undefined);
  }

  // ---------------------------------------------------------------------------------------------- for other modules

  /**
   * CoursesPublicApi.studentScopeOfCourse (CRS-032, for PV-5): the users of the course's user grants and the current
   * members of its group grants (CRS-016), whatever the grants' interval; whether a grant "to all signed-in" exists.
   * null = no such course. No authorization: the caller checked `result.filter-course` (course owner / admin).
   */
  async studentScope(courseId: string): Promise<CourseStudentScope | null> {
    const doc = await this.collection.findOne({ _id: { $eq: courseId } }, { projection: { accessGrants: 1 } });
    if (doc === null) return null;
    const userIds = new Set<string>();
    const groupIds: string[] = [];
    let allAuthenticated = false;
    for (const g of doc.accessGrants) {
      if (g.target.type === 'all-authenticated') allAuthenticated = true;
      else if (g.target.type === 'user' && g.target.userId !== undefined) userIds.add(g.target.userId);
      else if (g.target.type === 'group' && g.target.groupId !== undefined) groupIds.push(g.target.groupId);
    }
    for (const id of await this.groups.memberIdsOfGroups(groupIds)) userIds.add(id);
    return { allAuthenticated, userIds: [...userIds].sort() };
  }

  // -------------------------------------------------------------------------------------------------------- helpers

  /**
   * CRS-031: every new owner gets room for one more course. Writes each owner's document first (serializes concurrent
   * writes of one owner), then counts that owner's other courses.
   */
  private async reserveOwners(session: ClientSession, owners: readonly string[], except: string | undefined) {
    const docs = this.mongo.db().collection<{ _id: string; writes: number }>(COURSE_OWNERS_COLLECTION);
    for (const owner of owners) {
      await docs.updateOne({ _id: owner }, { $inc: { writes: 1 } }, { upsert: true, session });
      const where: Filter<CourseDocument> =
        except === undefined ? { ownerIds: owner } : { ownerIds: owner, _id: { $ne: except } };
      if ((await this.collection.countDocuments(where, { session })) >= MAX_COURSES_PER_OWNER)
        throw new TransactionAbort(COURSE_LIMIT_REACHED);
    }
  }

  /**
   * The chapters of a create or update (CRS-004): each must be readable by the caller now (422 CHAPTER_NOT_FOUND at its
   * index, the same answer for a missing and a hidden one); a chapter that was in the course already and is gone
   * now (deleted) is dropped instead. A newly added chapter must also be the caller's own or shared with her
   * (`share`/`edit`; ADR 0010 R101, CRS-036: 422 CHAPTER_NOT_SHARED at its index), unless she may edit any course
   * (`course.edit-others`, the admin). Chapters already in the course are not checked again (R102: a chapter whose
   * right ended stays).
   */
  private async checkChapters(
    principal: Principal,
    ids: readonly string[],
    before: readonly string[],
  ): Promise<Result<string[], AppError>> {
    const added = ids.filter((id) => !before.includes(id));
    const anyChapter = actionFilter(this.matrix, 'course.edit-others', principal).unrestricted;
    const [readable, facts] = await Promise.all([
      this.readable(principal, ids),
      anyChapter || added.length === 0 ? new Map<string, CourseChapterFacts>() : this.chapters.chapterFacts(added),
    ]);
    const errors = ids.flatMap((id, i) => {
      if (before.includes(id)) return [];
      if (!readable.has(id)) return [{ pointer: `/chapterIds/${i}`, code: 'CHAPTER_NOT_FOUND' }];
      const f = facts.get(id);
      if (!anyChapter && (f === undefined || !reachedBy(principal.sub, f))) {
        return [{ pointer: `/chapterIds/${i}`, code: 'CHAPTER_NOT_SHARED' }];
      }
      return [];
    });
    if (errors.length > 0) return err({ code: 'VALIDATION_FAILED', errors });
    return ok(ids.filter((id) => readable.has(id)));
  }

  private publishChaptersChanged(session: ClientSession, doc: CourseDocument): Promise<unknown> {
    return this.events.publish(session, {
      type: 'CourseChaptersChanged',
      version: EVENT_VERSION,
      aggregate: { type: 'course', id: doc._id },
      data: { courseId: doc._id, chapterIds: doc.chapterIds, ownerIds: doc.ownerIds, version: doc.revision },
    });
  }

  /** The course as the write's transaction reads it, the permission decided on it; a refusal aborts. */
  private async requireAllowed(id: string, check: CourseWriteCheck, session: ClientSession): Promise<CourseDocument> {
    const before = await this.collection.findOne({ _id: id }, { session });
    if (before === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
    const refused = check(before);
    if (refused !== null) throw new TransactionAbort(refused);
    return before;
  }

  /** A refused write; a lost permission is audited as denied, once, after the transaction. */
  private refused(action: string, permission: string, doc: CourseDocument, error: AppError): Result<never, AppError> {
    if (error.code === 'NOT_PERMITTED') {
      this.audit.record({
        action,
        outcome: 'denied',
        reason: 'NOT_PERMITTED: the course owners changed before the write',
        permissions: [permission],
        entity: { type: 'course', id: doc._id, name: doc.name },
      });
    }
    return err(error);
  }

  private async whyNot(id: string, session?: ClientSession): Promise<AppError> {
    const now = await this.collection.findOne({ _id: id }, session === undefined ? {} : { session });
    return versionProblem(now);
  }

  private audited(action: string, doc: CourseDocument): void {
    this.audit.record({ action, outcome: 'success', entity: { type: 'course', id: doc._id, name: doc.name } });
  }
}

/** ADR 0010 R100, R101: `sub` owns the chapter or has a right to it, so her course grants reach it. */
function reachedBy(sub: string, f: CourseChapterFacts): boolean {
  return (f.ownerId !== null && f.ownerId === sub) || f.collaboratorIds.includes(sub);
}

/** CRS-039: the chapters of the course (that still exist) a grant does not reach (CRS-035); none for an admin's. */
function unreached(
  g: Pick<CourseGrantDocument, 'createdByAdmin' | 'creatorId'>,
  chapterIds: readonly string[],
  facts: ReadonlyMap<string, CourseChapterFacts>,
): string[] {
  if (g.createdByAdmin) return [];
  return chapterIds.filter((id) => {
    const f = facts.get(id);
    return f !== undefined && !reachedBy(g.creatorId, f);
  });
}

/** CourseInput after its shape: the trimmed name must not be empty (422 REQUIRED); a blank description = null. */
function cleanInput(input: CourseInput): Result<Pick<CourseDocument, 'name' | 'nameKey' | 'description'>, AppError> {
  const name = input.name.trim();
  if (name === '') return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/name', code: 'REQUIRED' }] });
  const description = input.description?.trim() ? input.description : null;
  return ok({ name, nameKey: courseNameKey(name), description });
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));
const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);
