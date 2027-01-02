import type { ClientSession, Db, MongoClient } from 'mongodb';
import { err, ok, transact, TransactionAbort, type AppError, type AuditLog, type Result } from '@mish/service-kit';
import { covers, lossFrom, notOver, planLoss } from '../../shared/access-loss';
import type { AccessCheck, ChapterAccessFields } from './access';
import {
  CHAPTERS_COLLECTION,
  MAX_COLLABORATORS,
  type AccessTarget,
  type ChapterCollaborator,
  type ChapterDocument,
  type CollaboratorRight,
} from './chapter';
import { requireAllowed } from './chapter-writes';
import {
  COURSE_PROJECTION_COLLECTION,
  inheritedGrants,
  reconcileChapter,
  type CourseProjectionDocument,
} from './course-grants';
import type { GroupDirectory, OwnerDirectory } from './ports';

/**
 * The write of a collaborator change after its read (ADR 0010, CRS-037): the new list, then the chapter's inherited
 * grants recomputed for its owner and collaborators (`reconcileChapter` writes `courseSync`, so a concurrent course
 * event or owner change conflicts with this transaction, T-B9-11). Exported for the deterministic race tests, which
 * interleave exactly these steps. Null when the chapter is gone.
 */
export async function writeCollaborators(
  db: Db,
  id: string,
  list: ChapterCollaborator[],
  session: ClientSession,
): Promise<ChapterDocument | null> {
  const written = await db
    .collection<ChapterDocument>(CHAPTERS_COLLECTION)
    .findOneAndUpdate({ _id: id }, { $set: { collaborators: list } }, { session, returnDocument: 'after' });
  if (written !== null) await reconcileChapter(db, written, session);
  return written;
}

/** A collaborator as the owner and the admin see them (CRS-034): `sub`, name, login and right, nothing else (S7). */
export interface ChapterCollaboratorView {
  readonly userId: string;
  readonly name: string | null;
  readonly login: string | null;
  readonly right: CollaboratorRight;
}

/**
 * CRS-049: the courses whose access stops reaching the chapter without the collaborator, and the students who lose the
 * chapter by it; `everyone` = the number is not known.
 */
export interface CollaboratorImpactView {
  readonly students: number;
  readonly everyone: boolean;
  /** When all that is taken is still to come, the earliest day it would start. */
  readonly from: string | null;
  readonly courses: readonly {
    readonly courseId: string;
    readonly name: string;
    readonly students: number;
    readonly everyone: boolean;
  }[];
}

/** The collaborators of a chapter (ADR 0010, CRS-034, CRS-037). */
export class ChapterCollaborators {
  constructor(
    private readonly mongo: MongoClient,
    private readonly audit: AuditLog,
    private readonly owners: OwnerDirectory,
    private readonly groups: GroupDirectory,
  ) {}

  /**
   * getChapterCollaboratorImpact (CRS-049): the chapter's grants as `delete` would leave them (`inheritedGrants` from
   * the same course projections, CRS-037) against those it holds now. A draft is read by no student.
   */
  async impact(doc: ChapterDocument, userId: string): Promise<CollaboratorImpactView> {
    const projections = await this.mongo
      .db()
      .collection<CourseProjectionDocument>(COURSE_PROJECTION_COLLECTION)
      .find({ chapterIds: doc._id })
      .toArray();
    const without = {
      ownerId: doc.ownerId,
      collaborators: (doc.collaborators ?? []).filter((c) => c.userId !== userId),
    };
    const staying = new Set<string>();
    const after = [
      ...doc.accessGrants.filter((g) => g.origin.type === 'direct'),
      ...projections.flatMap((p) => {
        const grants = inheritedGrants(p, doc._id, without);
        for (const g of grants) staying.add(`${p._id}:${g.id}`);
        return grants;
      }),
    ];
    const going = new Map<string, ChapterDocument['accessGrants']>();
    for (const g of doc.accessGrants) {
      const { type, courseId } = g.origin;
      if (type !== 'course' || courseId === undefined || staying.has(`${courseId}:${g.id}`)) continue;
      going.set(courseId, [...(going.get(courseId) ?? []), g]);
    }
    const now = new Date();
    // A course whose other grant keeps giving the same people the chapter doesn't stop reaching it.
    const stops = (courseId: string) =>
      going
        .get(courseId)!
        .some(
          (lost) =>
            notOver(lost, now) &&
            !after.some(
              (kept) =>
                kept.origin.courseId === courseId &&
                (kept.target.type === 'all-authenticated' || sameTarget(kept.target, lost.target)) &&
                covers(kept, lost, now),
            ),
        );
    const affected = [...going.keys()].filter(stops);
    const names = await this.groups.courseNames(affected);
    const courses = affected.filter((id) => names.has(id));
    const plan = planLoss(
      doc.state === 'published' ? courses.map((id) => ({ lost: going.get(id)!, kept: after })) : [],
      now,
    );
    const count = await this.groups.countLosing(plan.targets);
    return {
      students: count.students,
      everyone: plan.everyone.size > 0,
      from: lossFrom(plan, count.students),
      courses: courses
        .map((courseId, key) => ({
          courseId,
          name: names.get(courseId)!,
          students: count.perKey.get(key) ?? 0,
          everyone: plan.everyone.has(key),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'cs') || a.courseId.localeCompare(b.courseId)),
    };
  }

  /**
   * listChapterCollaborators (CRS-034, ADR 0010 R103): name and login from the known users (null when unknown or
   * erased), sorted by name (unknown last), then by id.
   */
  async list(doc: Pick<ChapterDocument, 'collaborators'>): Promise<ChapterCollaboratorView[]> {
    const list = doc.collaborators ?? [];
    const profiles = list.length === 0 ? new Map() : await this.owners.profiles(list.map((c) => c.userId));
    const views = list.map((c): ChapterCollaboratorView => {
      const p = profiles.get(c.userId);
      return { userId: c.userId, name: p?.name ?? null, login: p?.login ?? null, right: c.right };
    });
    return views.sort(
      (a, b) =>
        (a.name === null ? 1 : 0) - (b.name === null ? 1 : 0) ||
        (a.name ?? '').localeCompare(b.name ?? '', 'cs') ||
        a.userId.localeCompare(b.userId),
    );
  }

  /**
   * putChapterCollaborator (CRS-034, CRS-037, AUD-012): gives `userId` the right `right`. The user must be a known
   * teacher (COLLABORATOR_NOT_TEACHER), not the owner (COLLABORATOR_IS_OWNER, decided on the chapter as the transaction
   * reads it), at most MAX_COLLABORATORS (COLLABORATOR_LIMIT_REACHED). Idempotent: the same right again writes nothing.
   * The chapter's `version` does not change (collaborators are not content, no event); the inherited grants from
   * courses are recomputed in the same transaction (CRS-035), so a share reaches at once.
   */
  async put(
    current: ChapterDocument,
    userId: string,
    right: CollaboratorRight,
    check: AccessCheck,
  ): Promise<Result<ChapterAccessFields, AppError>> {
    if (!(await this.owners.isTeacher(userId))) return err(collaboratorRefused('COLLABORATOR_NOT_TEACHER'));
    return this.change(current, userId, check, (before) => {
      if (before.ownerId === userId) throw new TransactionAbort(collaboratorRefused('COLLABORATOR_IS_OWNER'));
      const list = before.collaborators ?? [];
      const held = list.find((c) => c.userId === userId);
      if (held?.right === right) return null;
      if (held === undefined && list.length >= MAX_COLLABORATORS) {
        throw new TransactionAbort(
          collaboratorRefused('COLLABORATOR_LIMIT_REACHED', { maxCollaborators: MAX_COLLABORATORS }),
        );
      }
      return held === undefined
        ? [...list, { userId, right }]
        : list.map((c) => (c.userId === userId ? { userId, right } : c));
    });
  }

  /**
   * deleteChapterCollaborator (CRS-037, R102): takes the right away; the course grants of that teacher stop reaching the
   * chapter in the same transaction. Not a collaborator: nothing changes, nothing is audited (AUD-004).
   */
  async delete(
    current: ChapterDocument,
    userId: string,
    check: AccessCheck,
  ): Promise<Result<ChapterAccessFields, AppError>> {
    return this.change(current, userId, check, (before) => {
      const list = before.collaborators ?? [];
      return list.some((c) => c.userId === userId) ? list.filter((c) => c.userId !== userId) : null;
    });
  }

  /**
   * One change of the collaborators in its own transaction: re-read the chapter, decide `chapter.manage-collaborators`
   * again on it (`check`, T-B9-10: the guard decided on the chapter the loader read; an owner change in between must
   * not let the old owner hand out a right on the new owner's chapter, R105 – NOT_PERMITTED, audited), let `next`
   * decide the new list (null = no change), write it with `courseSync` bumped by the recomputation of the inherited
   * grants (`writeCollaborators`: every writer that decides about this chapter's reach conflicts with this one,
   * T-B9-11). Not versioned: a concurrent content save does not conflict with it, and an open editor's version stays
   * valid; the check, not a version, is what stops a stale request.
   */
  private async change(
    { _id: id, name }: Pick<ChapterDocument, '_id' | 'name'>,
    userId: string,
    check: AccessCheck,
    next: (before: ChapterAccessFields) => ChapterCollaborator[] | null,
  ): Promise<Result<ChapterAccessFields, AppError>> {
    let change: { from: CollaboratorRight | null; to: CollaboratorRight | null } | null = null;
    const collection = this.mongo.db().collection<ChapterDocument>(CHAPTERS_COLLECTION);
    const result = await transact(this.mongo, async (session): Promise<ChapterAccessFields> => {
      change = null;
      const before = await requireAllowed(collection, id, check, session);
      const list = next(before);
      if (list === null) return before;
      const written = await writeCollaborators(this.mongo.db(), id, list, session);
      if (written === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
      change = {
        from: (before.collaborators ?? []).find((c) => c.userId === userId)?.right ?? null,
        to: list.find((c) => c.userId === userId)?.right ?? null,
      };
      return written;
    });
    if (!result.ok) {
      if (result.error.code === 'NOT_PERMITTED') {
        this.audit.record({
          action: 'chapter.collaborators',
          outcome: 'denied',
          reason: 'NOT_PERMITTED: the chapter changed hands before the change was written (T-B9-10)',
          permissions: ['chapter.manage-collaborators'],
          entity: { type: 'chapter', id, name },
        });
      }
      return result;
    }
    const after = result.value;
    const done = change as { from: CollaboratorRight | null; to: CollaboratorRight | null } | null;
    if (done !== null) {
      this.audit.record({
        action: 'chapter.collaborators',
        outcome: 'success',
        entity: { type: 'chapter', id: after._id, name: after.name },
        collaborator: { userId, from: done.from, to: done.to },
      });
    }
    return ok(after);
  }
}

const sameTarget = (a: AccessTarget, b: AccessTarget) =>
  a.type === b.type && a.userId === b.userId && a.groupId === b.groupId;

/** CRS-034: a refused collaborator, reported on the `userId` path parameter. */
const collaboratorRefused = (code: string, params?: Record<string, unknown>): AppError => ({
  code: 'VALIDATION_FAILED',
  errors: [{ parameter: 'userId', code, ...(params === undefined ? {} : { params }) }],
});
