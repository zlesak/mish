import { Inject, Injectable } from '@nestjs/common';
import { ObjectId, type ClientSession, type Collection, type Filter, type MongoClient } from 'mongodb';
import {
  DomainEventPublisher,
  err,
  isDuplicateKey,
  KIT_AUDIT,
  KIT_MONGO,
  ok,
  type AppError,
  type AuditLog,
  type PendingFilter,
  type Principal,
  type Result,
  noteIdempotentWrite,
  lastSave,
  versionProblem,
  withTransaction,
} from '@mish/service-kit';
import type { GrantedGroup } from '../../shared/grant-group';
import { literalRegex } from '../../shared/query-text';
import { KEY_SPAN, type LossCount, type LossTarget } from '../../shared/access-loss';
import { UsersPublicApi } from '../users';
import { readFilter } from './access';
import { COURSES_COLLECTION, type CourseDocument } from './course';
import {
  codeActive,
  GROUP_OWNERS_COLLECTION,
  GROUPS_COLLECTION,
  MAX_CODE_VALIDITY_MS,
  MAX_GROUPS_PER_OWNER,
  MAX_MEMBERS,
  nameKey,
  toDetailView,
  toListView,
  type GroupDocument,
  type GroupInput,
  type GroupView,
  type JoinCodeInput,
  type JoinCodeState,
  type ListQuery,
  type OwnerChange,
} from './group';
import { COURSES_OPTIONS, generateCode, JoinCodeHasher, normalizeCode, type CoursesOptions } from './join-code';
import { COURSES_CLOCK, JoinLimiter, type Clock } from './join-limit';

const EVENT_VERSION = 1;
/** A fresh code colliding with another group's (40 bits) is drawn again; more than this many times = a bug. */
const CODE_DRAWS = 5;

const GROUP_SYNCED: AppError = { code: 'GROUP_SYNCED' };
const GROUP_FULL: AppError = { code: 'GROUP_FULL', params: { maxMembers: MAX_MEMBERS } };
const GROUP_LIMIT_REACHED: AppError = { code: 'GROUP_LIMIT_REACHED', params: { maxGroups: MAX_GROUPS_PER_OWNER } };
const JOIN_CODE_INVALID: AppError = { code: 'JOIN_CODE_INVALID' };

/** The most groups `listMyGroups` answers (CRS-046), far above what a student is in. */
const MAX_MEMBERSHIPS = 100;

/**
 * Groups (course.yaml `/groups/**`, ADR 0007 R60–R62). Authorization happened in the guard (matrix `group.*`, the
 * loader hides foreign groups from teachers, CRS-019); domain rules come here, after it (AUTH-021). Every write is
 * conditional on the stored state (version for name and description, `source: manual`, the member bound, the code's
 * hash), so concurrent writes cannot break the rules between a read and a write.
 */
@Injectable()
export class GroupsService {
  private readonly hasher: JoinCodeHasher;
  private readonly limiter: JoinLimiter;

  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    @Inject(COURSES_CLOCK) private readonly clock: Clock,
    @Inject(COURSES_OPTIONS) options: CoursesOptions,
    private readonly events: DomainEventPublisher,
    private readonly users: UsersPublicApi,
  ) {
    this.hasher = new JoinCodeHasher(options.groupCodeKey);
    this.limiter = new JoinLimiter(() => this.mongo.db(), clock);
  }

  get collection(): Collection<GroupDocument> {
    return this.mongo.db().collection<GroupDocument>(GROUPS_COLLECTION);
  }

  get(id: string): Promise<GroupDocument | null> {
    return this.collection.findOne({ _id: { $eq: id } });
  }

  // ------------------------------------------------------------------------------------------------------- reading

  /** listGroups: the matrix filter (own groups for a teacher, Q14 B) is part of the query, so `total` agrees. */
  async list(
    query: ListQuery,
    filter: PendingFilter,
    principal: Principal,
  ): Promise<{ total: number; page: number; elements: GroupView[] }> {
    const access = readFilter(filter, principal);
    if (access === null) return { total: 0, page: query.page, elements: [] };
    const and: Filter<GroupDocument>[] = [access];
    const name = nameKey(query.name ?? '');
    if (name) and.push({ nameKey: { $regex: literalRegex(name) } });
    if (query.source !== undefined) and.push({ source: query.source });
    if (query.ownerId !== undefined) and.push({ ownerId: { $in: query.ownerId } });
    if (query.memberId !== undefined) and.push({ memberIds: { $in: query.memberId } });
    const where: Filter<GroupDocument> = and.length === 1 ? and[0]! : { $and: and };
    const [docs, total] = await Promise.all([
      this.collection
        .find(where, { projection: { joinCode: 0 } })
        .sort({ nameKey: 1, _id: 1 })
        .skip(query.page * query.size)
        .limit(query.size)
        .toArray(),
      this.collection.countDocuments(where),
    ]);
    const elements = docs.map(toListView);
    return { total, page: query.page, elements: await this.named(elements, principal) };
  }

  /** listMyGroups (CRS-046): only the caller's own memberships, each with the owner's name and nothing more. */
  async memberships(sub: string): Promise<{ id: string; name: string; ownerName: string | null }[]> {
    const docs = await this.collection
      .find({ memberIds: sub }, { projection: { name: 1, ownerId: 1 } })
      .sort({ nameKey: 1, _id: 1 })
      .limit(MAX_MEMBERSHIPS)
      .toArray();
    const names = await this.users.displayNames([...new Set(docs.map((d) => d.ownerId))]);
    return docs.map((d) => ({ id: d._id, name: d.name, ownerName: names.get(d.ownerId) ?? null }));
  }

  /** getGroup and the answer of every write: members with name and login (known users), the code's state. */
  async detail(doc: GroupDocument, principal: Principal): Promise<GroupView> {
    const view = toDetailView(doc, await this.users.profiles(doc.memberIds), this.clock());
    return (await this.named([view], principal))[0]!;
  }

  /** CRS-043: the owners' display names, only for the admin. */
  private async named(views: GroupView[], principal: Principal): Promise<GroupView[]> {
    if (!principal.roles.has('admin')) return views;
    const names = await this.users.displayNames([...new Set(views.map((v) => v.ownerId))]);
    return views.map((v) => ({ ...v, ownerName: names.get(v.ownerId) ?? null }));
  }

  /** CoursesPublicApi.groupIdsOf: read on every request (CRS-016, S6), through the memberIds index. */
  async groupIdsOf(sub: string): Promise<string[]> {
    if (sub === '') return [];
    const docs = await this.collection.find({ memberIds: sub }, { projection: { _id: 1 } }).toArray();
    return docs.map((d) => d._id);
  }

  /** The current members of the groups among `ids` (CRS-016), each once; missing groups have none (CRS-032). */
  async memberIdsOfGroups(ids: readonly string[]): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const docs = await this.collection.find({ _id: { $in: unique } }, { projection: { memberIds: 1 } }).toArray();
    return [...new Set(docs.flatMap((d) => d.memberIds))];
  }

  /**
   * How many students a change takes something from (CRS-048, CRS-049), counted by the database in one aggregation: the
   * current members of the targets' groups and the targets' users, each once; a student loses a key when one of her
   * targets loses a period of it and none keeps that period (planLoss). No member is read into the application.
   */
  async countLosing(targets: readonly LossTarget[]): Promise<LossCount> {
    if (targets.length === 0) return { students: 0, perKey: new Map() };
    const groups = targets.flatMap((t) => (t.groupId === undefined ? [] : [{ g: t.groupId, l: t.lost, k: t.kept }]));
    const users = targets.flatMap((t) => (t.userId === undefined ? [] : [{ m: t.userId, l: t.lost, k: t.kept }]));
    const union = (field: string) => ({
      $reduce: { input: field, initialValue: [], in: { $setUnion: ['$$value', '$$this'] } },
    });
    const [counted] = await this.mongo
      .db()
      .aggregate<{ students: { n: number }[]; perKey: { _id: number; n: number }[] }>(
        [
          { $documents: { $literal: groups } },
          {
            $lookup: {
              from: GROUPS_COLLECTION,
              localField: 'g',
              foreignField: '_id',
              pipeline: [{ $project: { _id: 0, memberIds: 1 } }],
              as: 'group',
            },
          },
          { $unwind: '$group' },
          { $unwind: '$group.memberIds' },
          { $project: { m: '$group.memberIds', l: 1, k: 1 } },
          { $unionWith: { pipeline: [{ $documents: { $literal: users } }] } },
          { $group: { _id: '$m', l: { $push: '$l' }, k: { $push: '$k' } } },
          { $project: { lost: { $setDifference: [union('$l'), union('$k')] } } },
          {
            $project: {
              keys: {
                $setUnion: [
                  { $map: { input: '$lost', in: { $toInt: { $floor: { $divide: ['$$this', KEY_SPAN] } } } } },
                ],
              },
            },
          },
          { $match: { 'keys.0': { $exists: true } } },
          {
            $facet: {
              students: [{ $count: 'n' }],
              perKey: [{ $unwind: '$keys' }, { $group: { _id: '$keys', n: { $sum: 1 } } }],
            },
          },
        ],
        { allowDiskUse: true },
      )
      .toArray();
    return {
      students: counted?.students[0]?.n ?? 0,
      perKey: new Map((counted?.perKey ?? []).map((r) => [r._id, r.n])),
    };
  }

  /**
   * id → name and owner of the groups among `ids` that exist, of any owner, for the grants of a chapter or course the
   * caller may manage (CRS-019): the caller authorized that.
   */
  async granted(ids: readonly string[]): Promise<ReadonlyMap<string, GrantedGroup>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const docs = await this.collection
      .find({ _id: { $in: unique } }, { projection: { name: 1, ownerId: 1 } })
      .toArray();
    return new Map(docs.map((d) => [d._id, { name: d.name, ownerId: d.ownerId }]));
  }

  // -------------------------------------------------------------------------------------------------------- writes

  /**
   * createGroup (CRS-014): always `manual`, the caller is the owner, no members, no code, version 1. At most
   * MAX_GROUPS_PER_OWNER groups per owner (CRS-021, #234): counted and inserted in one transaction that first writes
   * the owner's document (GROUP_OWNERS_COLLECTION), so concurrent creations of one owner are serialized and never pass
   * the bound together; deleting a group frees its place (the count is of existing groups).
   */
  async create(input: GroupInput, principal: Principal): Promise<Result<GroupView, AppError>> {
    const fields = cleanInput(input);
    if (!fields.ok) return fields;
    const now = this.clock();
    const doc: GroupDocument = {
      _id: new ObjectId().toHexString(),
      ...fields.value,
      source: 'manual',
      ownerId: principal.sub,
      creatorId: principal.sub,
      creatorName: await this.users.displayName(principal.sub),
      created: now,
      updated: now,
      version: 1,
      memberIds: [],
      joinCode: null,
    };
    const owners = this.mongo.db().collection<{ _id: string; creations: number }>(GROUP_OWNERS_COLLECTION);
    let created = false;
    await withTransaction(this.mongo, async (session) => {
      created = false;
      await owners.updateOne({ _id: principal.sub }, { $inc: { creations: 1 } }, { upsert: true, session });
      if ((await this.collection.countDocuments({ ownerId: principal.sub }, { session })) >= MAX_GROUPS_PER_OWNER)
        return;
      await this.collection.insertOne(doc, { session });
      await noteIdempotentWrite(session, { id: doc._id });
      created = true;
    });
    if (!created) return err(GROUP_LIMIT_REACHED);
    this.audited('create', doc);
    return ok(await this.detail(doc, principal));
  }

  /** updateGroup: name and description over the expected version (409 VERSION_CONFLICT), manual groups only. */
  async update(
    current: GroupDocument,
    input: GroupInput & { version: number },
    principal: Principal,
  ): Promise<Result<GroupView, AppError>> {
    if (current.source !== 'manual') return err(GROUP_SYNCED);
    const fields = cleanInput(input);
    if (!fields.ok) return fields;
    const after = await this.collection.findOneAndUpdate(
      { _id: current._id, source: 'manual', version: input.version },
      { $set: { ...fields.value, updated: this.clock(), ...lastSave(input.version + 1) }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    );
    if (after === null) return err(await this.whyNot(current._id));
    this.audited('update', after);
    return ok(await this.detail(after, principal));
  }

  /**
   * changeGroupOwner (CRS-043): only ownerId (and the version) changes; members, the code and the grants to the group
   * stay. The new owner must be a known teacher; MAX_GROUPS_PER_OWNER does not apply, so no group is left behind. The
   * present owner again changes nothing and is not audited (AUD-004).
   */
  async changeOwner(
    current: GroupDocument,
    { ownerId, version }: OwnerChange,
    principal: Principal,
  ): Promise<Result<GroupView, AppError>> {
    if (current.source !== 'manual') return err(GROUP_SYNCED);
    if (ownerId === current.ownerId) {
      if (version !== current.version) return err(await this.whyNot(current._id));
      return ok(await this.detail(current, principal));
    }
    if (!(await this.users.isTeacher(ownerId))) {
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }] });
    }
    const after = await this.collection.findOneAndUpdate(
      { _id: current._id, source: 'manual', version },
      { $set: { ownerId, updated: this.clock(), ...lastSave(version + 1) }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    );
    if (after === null) return err(await this.whyNot(current._id));
    this.audited('owner-changed', after);
    return ok(await this.detail(after, principal));
  }

  /**
   * deleteGroup (CRS-020): the group and its code go; `GroupDeleted` (version = last + 1, the tombstone version) in
   * the same transaction, so `chapters` removes the group's chapter grants. Access ends at once anyway: the group has
   * no members any more (CoursesPublicApi.groupIdsOf).
   */
  async delete(current: GroupDocument): Promise<Result<void, AppError>> {
    if (current.source !== 'manual') return err(GROUP_SYNCED);
    let deleted: GroupDocument | null = null;
    await withTransaction(this.mongo, async (session) => {
      deleted = await this.collection.findOneAndDelete({ _id: current._id, source: 'manual' }, { session });
      if (deleted === null) return;
      // Course grants to the group go with it (PV-3): access through them ended anyway (no members); `chapters`
      // removes the grants inherited from them on GroupDeleted, which also drops them from its course projection.
      await this.mongo
        .db()
        .collection<CourseDocument>(COURSES_COLLECTION)
        .updateMany(
          { 'accessGrants.target.groupId': deleted._id },
          { $pull: { accessGrants: { 'target.type': 'group', 'target.groupId': deleted._id } as never } },
          { session },
        );
      await this.publishDeleted(session, deleted);
    });
    if (deleted === null) return err(await this.whyNot(current._id));
    this.audited('delete', deleted);
    return ok(undefined);
  }

  /**
   * CRS-020 for a course grant: writes the group's document in the grant's transaction, so that transaction and
   * deleteGroup conflict and whichever comes second sees the first. False = the group is gone.
   */
  async holdForGrant(id: string, session: ClientSession): Promise<boolean> {
    const res = await this.collection.updateOne({ _id: id }, { $inc: { grantWrites: 1 } }, { session });
    return res.matchedCount === 1;
  }

  /**
   * addGroupMembers (CRS-015): only known users (USER_UNKNOWN per unknown `sub`, nothing added); members already there
   * are skipped; the whole request is refused when the group would exceed MAX_MEMBERS (GROUP_FULL). One conditional
   * update, so two concurrent additions cannot pass the bound together.
   */
  async addMembers(
    current: GroupDocument,
    userIds: readonly string[],
    principal: Principal,
  ): Promise<Result<GroupView, AppError>> {
    if (current.source !== 'manual') return err(GROUP_SYNCED);
    const known = await this.users.profiles(userIds);
    // R61, S7: members are added from the searchStudents population; a teacher or admin answers like an unknown user,
    // so the detail never shows their login and the answer is no oracle for "is a teacher" (DEVCR-V11-7 NIT 2).
    const unknown = userIds.flatMap((id, i) =>
      known.get(id)?.student === true ? [] : [{ pointer: `/userIds/${i}`, code: 'USER_UNKNOWN' }],
    );
    if (unknown.length > 0) return err({ code: 'VALIDATION_FAILED', errors: unknown });
    const after = await this.collection.findOneAndUpdate(
      {
        _id: current._id,
        source: 'manual',
        $expr: { $lte: [{ $size: { $setUnion: ['$memberIds', [...userIds]] } }, MAX_MEMBERS] },
      },
      { $addToSet: { memberIds: { $each: [...userIds] } }, $set: { updated: this.clock() } },
      { returnDocument: 'after' },
    );
    if (after === null) {
      const now = await this.get(current._id);
      if (now === null) return err({ code: 'NOT_FOUND' });
      return err(now.source !== 'manual' ? GROUP_SYNCED : GROUP_FULL);
    }
    this.audit.record({ action: 'members-added', outcome: 'success', entity: entityOf(after) });
    return ok(await this.detail(after, principal));
  }

  /** removeGroupMember (CRS-016): the member loses access through the group at their next request. Not a member = 204. */
  async removeMember(current: GroupDocument, userId: string): Promise<Result<void, AppError>> {
    if (current.source !== 'manual') return err(GROUP_SYNCED);
    const res = await this.collection.updateOne(
      { _id: current._id, source: 'manual' },
      { $pull: { memberIds: userId }, $set: { updated: this.clock() } },
    );
    if (res.matchedCount === 0) return err(await this.whyNot(current._id));
    this.audit.record({ action: 'member-removed', outcome: 'success', entity: entityOf(current) });
    return ok(undefined);
  }

  /**
   * createGroupJoinCode (R62, CRS-017): a fresh code replaces the previous one; only its keyed hash is stored, the code
   * itself is in this response only (never logged or audited). validTo after validFrom (or now) and at most a year
   * from now, else 422.
   */
  async createCode(
    current: GroupDocument,
    input: JoinCodeInput,
  ): Promise<Result<JoinCodeState & { code: string }, AppError>> {
    if (current.source !== 'manual') return err(GROUP_SYNCED);
    const now = this.clock();
    const validFrom = input.validFrom ? new Date(input.validFrom) : null;
    const validTo = new Date(input.validTo);
    const start = validFrom ?? now;
    if (validTo.getTime() <= start.getTime() || validTo.getTime() > now.getTime() + MAX_CODE_VALIDITY_MS) {
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/validTo', code: 'JOIN_CODE_VALIDITY_INVALID' }] });
    }
    for (let draw = 0; draw < CODE_DRAWS; draw++) {
      const code = generateCode();
      const joinCode = { hash: this.hasher.hash(code), validFrom, validTo, created: now };
      try {
        const res = await this.collection.updateOne(
          { _id: current._id, source: 'manual' },
          { $set: { joinCode, updated: now } },
        );
        if (res.matchedCount === 0) return err(await this.whyNot(current._id));
      } catch (e) {
        if (isDuplicateKey(e)) continue; // another group holds this code (unique index on the hash): draw again
        throw e;
      }
      this.audit.record({ action: 'join-code-created', outcome: 'success', entity: entityOf(current) });
      return ok({
        code,
        validFrom: validFrom?.toISOString() ?? null,
        validTo: validTo.toISOString(),
        active: codeActive(joinCode, now),
        created: now.toISOString(),
      });
    }
    throw new Error('join code: no free code after repeated draws');
  }

  /** deleteGroupJoinCode: the code stops working at once; no code = 204 too. */
  async deleteCode(current: GroupDocument): Promise<Result<void, AppError>> {
    if (current.source !== 'manual') return err(GROUP_SYNCED);
    const res = await this.collection.updateOne(
      { _id: current._id, source: 'manual' },
      { $set: { joinCode: null, updated: this.clock() } },
    );
    if (res.matchedCount === 0) return err(await this.whyNot(current._id));
    this.audit.record({ action: 'join-code-deleted', outcome: 'success', entity: entityOf(current) });
    return ok(undefined);
  }

  /**
   * joinGroup (R62, CRS-015, CRS-017, CRS-018): the attempt is reserved against the limit before the code is looked at
   * (429 with Retry-After once 10 failed in the last hour, the correct code too). A code that is malformed, unknown,
   * switched off, expired or not valid yet is the same JOIN_CODE_INVALID and stays counted; a join, an existing
   * membership (idempotent 200) and a full group (GROUP_FULL) are taken back. Audit `join` on group, never the code.
   */
  async join(principal: Principal, typed: string): Promise<Result<{ groupId: string; name: string }, AppError>> {
    const reservation = await this.limiter.reserve(principal.sub);
    if (!reservation.ok) {
      const seconds = reservation.retryAfterSeconds;
      this.joinAudit('denied', undefined, 'TOO_MANY_ATTEMPTS');
      return err({ code: 'TOO_MANY_ATTEMPTS', retryAfterSeconds: seconds, params: { retryAfterSeconds: seconds } });
    }
    const outcome = await this.tryJoin(principal.sub, typed);
    if (outcome.ok || outcome.error.code === 'GROUP_FULL') {
      await this.limiter.release(principal.sub, reservation.token);
    }
    if (outcome.ok) this.joinAudit('success', { type: 'group', id: outcome.value.groupId, name: outcome.value.name });
    else this.joinAudit('failure', undefined, outcome.error.code);
    return outcome;
  }

  private async tryJoin(sub: string, typed: string): Promise<Result<{ groupId: string; name: string }, AppError>> {
    const code = normalizeCode(typed);
    if (code === null) return err(JOIN_CODE_INVALID);
    const hash = this.hasher.hash(code);
    const now = this.clock();
    const doc = await this.collection.findOne({ 'joinCode.hash': hash }, { projection: { memberIds: 0 } });
    if (doc === null || doc.source !== 'manual' || doc.joinCode === null || !codeActive(doc.joinCode, now)) {
      return err(JOIN_CODE_INVALID);
    }
    const joined = { groupId: doc._id, name: doc.name };
    // One conditional write: still this code, not a member yet, room for one more (CRS-015).
    const res = await this.collection.updateOne(
      {
        _id: doc._id,
        source: 'manual',
        'joinCode.hash': hash,
        memberIds: { $ne: sub },
        [`memberIds.${MAX_MEMBERS - 1}`]: { $exists: false },
      },
      { $push: { memberIds: sub }, $set: { updated: now } },
    );
    if (res.modifiedCount === 1) return ok(joined);
    const again = await this.collection.findOne({ _id: doc._id });
    if (again?.memberIds.includes(sub)) return ok(joined);
    if (again === null || again.joinCode?.hash !== hash) return err(JOIN_CODE_INVALID);
    return err(GROUP_FULL);
  }

  // -------------------------------------------------------------------------------------------------------- helpers

  private publishDeleted(session: ClientSession, doc: GroupDocument): Promise<unknown> {
    // docs/events.md: ids and the version only, never names of people or members.
    return this.events.publish(session, {
      type: 'GroupDeleted',
      version: EVENT_VERSION,
      aggregate: { type: 'group', id: doc._id },
      data: { groupId: doc._id, version: doc.version + 1 },
    });
  }

  /** Why a conditional write on a manual group matched nothing: gone (404), synced (409) or another version (409). */
  private async whyNot(id: string): Promise<AppError> {
    const now = await this.get(id);
    if (now !== null && now.source !== 'manual') return GROUP_SYNCED;
    return versionProblem(now);
  }

  private audited(action: string, doc: GroupDocument): void {
    this.audit.record({ action, outcome: 'success', entity: entityOf(doc) });
  }

  private joinAudit(
    outcome: 'success' | 'denied' | 'failure',
    entity?: { type: string; id: string; name: string },
    reason?: string,
  ): void {
    this.audit.record({
      action: 'join',
      outcome,
      entity: entity ?? { type: 'group' },
      ...(reason === undefined ? {} : { reason }),
    });
  }
}

const entityOf = (doc: GroupDocument) => ({ type: 'group', id: doc._id, name: doc.name });

/** GroupInput after its shape: the trimmed name must not be empty (422 REQUIRED); a blank description = null. */
function cleanInput(input: GroupInput): Result<Pick<GroupDocument, 'name' | 'nameKey' | 'description'>, AppError> {
  const name = input.name.trim();
  if (name === '') return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/name', code: 'REQUIRED' }] });
  const description = input.description?.trim() ? input.description : null;
  return ok({ name, nameKey: nameKey(name), description });
}
