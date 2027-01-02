import { BSON, ObjectId, type ClientSession, type Collection, type MongoClient } from 'mongodb';
import {
  err,
  noteIdempotentWrite,
  ok,
  transact,
  TransactionAbort,
  type AppError,
  type AuditLog,
  type Principal,
  type Result,
} from '@mish/service-kit';
import { grantGroupFields, otherGroupOwners, type GrantedGroup } from '../../shared/grant-group';
import { parseGrantInput, grantActive, sameGrant, type AccessGrantInput } from '../../shared/grant-input';
import type { AccessCheck } from './access';
import {
  MAX_ACCESS_GRANTS,
  OTHER_WRITE_BSON_BUDGET,
  type AccessGrantDocument,
  type AccessGrantView,
  type ChapterDocument,
} from './chapter';
import { isTooLarge } from './chapter-store';
import { requireAllowed } from './chapter-writes';
import { forgetGroupInCourses } from './course-grants';
import { GroupGuards } from './group-guards';
import type { GroupDirectory, OwnerDirectory } from './ports';

/** The access grants of a chapter (#119, CRS-002/003, CRS-020). */
export class ChapterAccessGrants {
  constructor(
    private readonly mongo: MongoClient,
    private readonly collection: Collection<ChapterDocument>,
    private readonly audit: AuditLog,
    private readonly owners: OwnerDirectory,
    private readonly groups: GroupDirectory,
  ) {}

  private get guards(): GroupGuards {
    return new GroupGuards(this.mongo.db());
  }

  /**
   * listChapterAccessGrants, for who manages the chapter: a group grant names its group (`groupName`, null once the
   * group is gone, CRS-020) and, for another's group, its owner (`groupOwnerName`, CRS-019); a user grant names its
   * user (`userName`, CRS-022, #234). Display names only.
   */
  async list(doc: ChapterDocument, principal: Principal): Promise<AccessGrantView[]> {
    const now = new Date();
    const names = await this.grantNames(doc.accessGrants, principal.sub);
    return doc.accessGrants.map((g) => grantView(doc._id, g, now, names));
  }

  /** One read of groups and one of users (students, owners of others' groups). */
  private async grantNames(grants: readonly AccessGrantDocument[], viewer: string): Promise<GrantNames> {
    const groupIds = grants.flatMap((g) => (g.target.type === 'group' && g.target.groupId ? [g.target.groupId] : []));
    const groups = groupIds.length === 0 ? new Map<string, GrantedGroup>() : await this.groups.grantedGroups(groupIds);
    const ids = [
      ...grants.flatMap((g) => (g.target.type === 'user' && g.target.userId ? [g.target.userId] : [])),
      ...otherGroupOwners(groups, viewer),
    ];
    const names = ids.length === 0 ? new Map<string, string>() : await this.owners.displayNames(ids);
    return { names, groups, viewer };
  }

  /**
   * createChapterAccessGrant (#119, CRS-002/003). A direct grant the chapter already holds (CRS-042) is answered as
   * stored, with nothing written or audited. A `group` target (v1.1, CRS-019) must be a group the caller owns (an
   * admin: any group), else 422 GROUP_NOT_FOUND, the same for a missing and a foreign group. The grant is then written
   * in one transaction with the group's guard document (`chapters_groups`): a tombstone left there by the `GroupDeleted`
   * consumer refuses the grant (GROUP_NOT_FOUND), and because both transactions write that document, a deletion that
   * races this write either commits first (then the tombstone is seen here) or conflicts and retries after this grant
   * committed (then the consumer removes it). No interleaving leaves a grant to a deleted group (CRS-020, N9).
   * `check` decides `access-grant.manage` again on the chapter as that transaction reads it.
   */
  async create(
    doc: ChapterDocument,
    input: AccessGrantInput,
    principal: Principal,
    check: AccessCheck,
  ): Promise<Result<AccessGrantView, AppError>> {
    const parsed = await parseGrantInput(input, (id) => this.groups.grantableGroup(principal, id));
    if (!parsed.ok) return parsed;
    const { target, group, validFrom, validTo } = parsed.value;
    const grant: AccessGrantDocument = {
      id: new ObjectId().toHexString(),
      target,
      validFrom,
      validTo,
      origin: { type: 'direct' },
      creatorId: principal.sub,
      created: new Date(),
    };
    const grown = { ...doc, accessGrants: [...doc.accessGrants, grant] };
    if (!directGrant(doc, grant) && BSON.calculateObjectSize(grown) > OTHER_WRITE_BSON_BUDGET) {
      return err(CHAPTER_DOCUMENT_TOO_LARGE);
    }
    let written: Result<AccessGrantDocument | null, AppError>;
    try {
      written = await transact(this.mongo, async (session) => {
        const before = await requireAllowed(this.collection, doc._id, check, session);
        if (group !== null) {
          if (await this.guards.hold(group.id, session)) {
            throw new TransactionAbort({
              code: 'VALIDATION_FAILED',
              errors: [{ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' }],
            });
          }
        }
        const existing = directGrant(before, grant);
        if (existing !== undefined) return existing;
        // Grants do not change the chapter's version (not its content; an open editor must not conflict).
        const res = await this.collection.updateOne(
          { _id: doc._id, [`accessGrants.${MAX_ACCESS_GRANTS - 1}`]: { $exists: false } },
          { $push: { accessGrants: grant } },
          { session },
        );
        if (res.matchedCount === 0) return null;
        await noteIdempotentWrite(session, { id: grant.id });
        return grant;
      });
    } catch (e) {
      if (isTooLarge(e)) return err(CHAPTER_DOCUMENT_TOO_LARGE);
      throw e;
    }
    if (!written.ok) return this.grantRefused('create', doc, written.error);
    const stored = written.value;
    if (stored === null) return err(grantLimit());
    if (stored.id === grant.id) {
      this.audit.record({ action: 'create', outcome: 'success', entity: { type: 'access-grant', id: grant.id } });
    }
    return ok(grantView(doc._id, stored, new Date(), await this.grantNames([stored], principal.sub)));
  }

  /**
   * The `GroupDeleted` consumer (CRS-020, docs/events.md), in the relay's transaction: leaves the group's tombstone and
   * removes every grant of the group from every chapter. Idempotent (a repeated or older delivery changes nothing new).
   * Grants are not the chapter's content, so the chapter's version does not change (as in createGrant).
   */
  async removeGroup(groupId: string, version: number, session: ClientSession): Promise<void> {
    await this.guards.bury(groupId, version, session);
    await this.collection.updateMany(
      { 'accessGrants.target.groupId': groupId },
      { $pull: { accessGrants: { 'target.type': 'group', 'target.groupId': groupId } as never } },
      { session },
    );
    // PV-3: inherited grants to the group went with the pull above; the course projection forgets them too, so a later
    // course event cannot write them out again.
    await forgetGroupInCourses(this.mongo.db(), groupId, session);
  }

  /**
   * deleteChapterAccessGrant: a grant inherited from a course is removed in the course (409 GRANT_INHERITED, CRS-005).
   * `check` as in createGrant, on the chapter the removal's transaction reads.
   */
  async delete(doc: ChapterDocument, grantId: string, check: AccessCheck): Promise<Result<void, AppError>> {
    const removed = await transact(this.mongo, async (session) => {
      const before = await requireAllowed(this.collection, doc._id, check, session);
      const grant = before.accessGrants.find((g) => g.id === grantId);
      if (grant === undefined) throw new TransactionAbort({ code: 'NOT_FOUND' });
      if (grant.origin.type === 'course') {
        throw new TransactionAbort({ code: 'GRANT_INHERITED', params: { courseId: grant.origin.courseId ?? null } });
      }
      await this.collection.updateOne(
        { _id: doc._id },
        { $pull: { accessGrants: { id: grantId, 'origin.type': 'direct' } as never } },
        { session },
      );
    });
    if (!removed.ok) return this.grantRefused('delete', doc, removed.error);
    this.audit.record({ action: 'delete', outcome: 'success', entity: { type: 'access-grant', id: grantId } });
    return ok(undefined);
  }

  /** A refused grant write; a lost permission is audited as denied on the chapter, as the guard does, once. */
  private grantRefused(action: 'create' | 'delete', doc: ChapterDocument, error: AppError): Result<never, AppError> {
    if (error.code === 'NOT_PERMITTED') {
      this.audit.record({
        action,
        outcome: 'denied',
        reason: 'NOT_PERMITTED: the chapter changed hands before the grant was written',
        permissions: ['access-grant.manage'],
        entity: { type: 'chapter', id: doc._id, name: doc.name },
      });
    }
    return err(error);
  }
}

const CHAPTER_DOCUMENT_TOO_LARGE: AppError = {
  code: 'VALIDATION_FAILED',
  errors: [{ pointer: '', code: 'CHAPTER_DOCUMENT_TOO_LARGE' }],
};

export const grantLimit = (): AppError => ({
  code: 'VALIDATION_FAILED',
  errors: [{ pointer: '', code: 'ACCESS_GRANT_LIMIT', params: { max: MAX_ACCESS_GRANTS } }],
});

/** The chapter's own grant of the same access; one inherited from a course is another grant (CRS-042). */
export function directGrant(
  chapter: Pick<ChapterDocument, 'accessGrants'>,
  grant: AccessGrantDocument,
): AccessGrantDocument | undefined {
  return chapter.accessGrants.find((held) => held.origin.type === 'direct' && sameGrant(held, grant));
}

interface GrantNames {
  readonly names: ReadonlyMap<string, string>;
  readonly groups: ReadonlyMap<string, GrantedGroup>;
  readonly viewer: string;
}

function grantView(
  chapterId: string,
  g: AccessGrantDocument,
  now: Date,
  { names, groups, viewer }: GrantNames,
): AccessGrantView {
  return {
    id: g.id,
    chapterId,
    target: g.target,
    validFrom: g.validFrom?.toISOString() ?? null,
    validTo: g.validTo?.toISOString() ?? null,
    origin: g.origin,
    active: grantActive(g, now),
    ...(g.target.type === 'group' ? grantGroupFields(groups.get(g.target.groupId ?? ''), names, viewer) : {}),
    ...(g.target.type === 'user' ? { userName: names.get(g.target.userId ?? '') ?? null } : {}),
    creatorId: g.creatorId,
    created: g.created.toISOString(),
  };
}
