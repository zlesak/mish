import type { ClientSession, Collection, Db } from 'mongodb';
import {
  CHAPTERS_COLLECTION,
  GROUP_GUARD_TTL_MS,
  GROUP_GUARDS_COLLECTION,
  type AccessGrantDocument,
  type AccessTarget,
  type ChapterDocument,
  type GroupGuardDocument,
} from './chapter';

/**
 * Grants inherited from courses (ADR 0003 rule 5, ADR 0009 R85, R86; CRS-005, CRS-026…029, S1, S2; docs/events.md
 * "Kurzy"). `chapters` keeps its own projection of each course – its chapters, owners and grants – filled only by the
 * course events, and writes the inherited grants of the course's chapters from it: never a synchronous call to
 * `courses` (that could see a newer course than the event being applied, events.md).
 *
 * Order independence (the relay guarantees no order, AS-04): the projection takes the chapters and owners of an event
 * only when its `version` is newer than the one it holds (`layoutVersion`); grants are facts keyed by id, a revoked id
 * is remembered (`revokedGrantIds`) so a late CourseAccessGranted cannot bring it back; CourseDeleted leaves a tombstone
 * (`deletedAtVersion`) after which every event of the course is ignored. After each event the inherited grants of the
 * course are recomputed from the projection (`reconcileCourse`), so the end state does not depend on the order.
 *
 * Q13 no (CRS-026, S1): a grant reaches a chapter of the course only when the chapter's owner is one of the course's
 * owners, or when an admin created it (`createdByAdmin`, to every chapter). changeChapterOwner recomputes the chapter
 * from the projection in its own transaction (`reconcileChapter`, CRS-029).
 *
 * Write skew: both the consumer and changeChapterOwner write every chapter they decide about (`courseSync` +1 on each
 * reconciled chapter), so two transactions that read the same chapter's owner and the same projection always conflict
 * on the chapter and one of them retries; no interleaving leaves an inherited grant computed from a stale owner.
 */
export const COURSE_PROJECTION_COLLECTION = 'chapters_courses';
/** Tombstones of deleted courses expire like the group tombstones (7 days, docs/events.md). */
export const COURSE_TOMBSTONE_TTL_MS = GROUP_GUARD_TTL_MS;

export interface ProjectedCourseGrant {
  readonly grantId: string;
  readonly target: AccessTarget;
  readonly validFrom: Date | null;
  readonly validTo: Date | null;
  readonly createdByAdmin: boolean;
  readonly creatorId: string;
  readonly created: Date;
}

export interface CourseProjectionDocument {
  /** The course id. */
  _id: string;
  /** `version` of the event whose chapters and owners are held; 0 = none yet. */
  layoutVersion: number;
  chapterIds: string[];
  ownerIds: string[];
  grants: ProjectedCourseGrant[];
  revokedGrantIds: string[];
  /** Tombstone (CRS-028): the course was deleted at this version; every later delivery of its events is ignored. */
  deletedAtVersion: number | null;
  /** Only on a tombstone (TTL). */
  expiresAt?: Date;
}

export type CourseEvent =
  | {
      readonly type: 'CourseAccessGranted';
      readonly courseId: string;
      readonly version: number;
      readonly grant: ProjectedCourseGrant;
      readonly chapterIds: readonly string[];
      readonly ownerIds: readonly string[];
    }
  | {
      readonly type: 'CourseAccessRevoked';
      readonly courseId: string;
      readonly version: number;
      readonly grantId: string;
    }
  | {
      readonly type: 'CourseChaptersChanged';
      readonly courseId: string;
      readonly version: number;
      readonly chapterIds: readonly string[];
      readonly ownerIds: readonly string[];
    }
  | { readonly type: 'CourseDeleted'; readonly courseId: string; readonly version: number };

const projections = (db: Db): Collection<CourseProjectionDocument> =>
  db.collection<CourseProjectionDocument>(COURSE_PROJECTION_COLLECTION);
const chapters = (db: Db): Collection<ChapterDocument> => db.collection<ChapterDocument>(CHAPTERS_COLLECTION);

const emptyProjection = (courseId: string): CourseProjectionDocument => ({
  _id: courseId,
  layoutVersion: 0,
  chapterIds: [],
  ownerIds: [],
  grants: [],
  revokedGrantIds: [],
  deletedAtVersion: null,
});

/**
 * Applies one course event to the projection and recomputes the course's inherited grants, in the relay's transaction
 * (the consumer's dedup record commits with it, AS-04). A repeated or late event changes nothing new.
 */
export async function applyCourseEvent(db: Db, event: CourseEvent, session: ClientSession): Promise<void> {
  const stored = await projections(db).findOne({ _id: event.courseId }, { session });
  if (stored !== null && stored.deletedAtVersion !== null) return;
  const p: CourseProjectionDocument = stored ?? emptyProjection(event.courseId);
  // The chapters before the event are written too (S1, DEVCR-PV-3 MAJOR-1): a chapter that leaves the course
  // (CourseChaptersChanged without it, CourseDeleted) while holding none of its grants gets its courseSync bump, so a
  // concurrent changeChapterOwner that recomputes it from the old projection conflicts and is retried.
  const before = [...p.chapterIds];
  switch (event.type) {
    case 'CourseAccessGranted': {
      takeLayout(p, event);
      const known = p.grants.some((g) => g.grantId === event.grant.grantId);
      if (!known && !p.revokedGrantIds.includes(event.grant.grantId) && !(await groupDeleted(db, event.grant, session)))
        p.grants.push(event.grant);
      break;
    }
    case 'CourseAccessRevoked':
      p.grants = p.grants.filter((g) => g.grantId !== event.grantId);
      if (!p.revokedGrantIds.includes(event.grantId)) p.revokedGrantIds.push(event.grantId);
      break;
    case 'CourseChaptersChanged':
      takeLayout(p, event);
      break;
    case 'CourseDeleted':
      p.deletedAtVersion = event.version;
      p.chapterIds = [];
      p.ownerIds = [];
      p.grants = [];
      p.revokedGrantIds = [];
      p.expiresAt = new Date(Date.now() + COURSE_TOMBSTONE_TTL_MS);
      break;
  }
  await projections(db).replaceOne({ _id: p._id }, p, { upsert: true, session });
  await reconcileCourse(db, p, before, session);
}

/** The chapters and owners of an event newer than the held ones (both are full lists, events.md). */
function takeLayout(
  p: CourseProjectionDocument,
  event: { readonly version: number; readonly chapterIds: readonly string[]; readonly ownerIds: readonly string[] },
): void {
  if (event.version <= p.layoutVersion) return;
  p.layoutVersion = event.version;
  p.chapterIds = [...event.chapterIds];
  p.ownerIds = [...event.ownerIds];
}

/**
 * A course grant to a group that `chapters` already knows as deleted (GroupDeleted tombstone, CRS-020) is not taken.
 * The guard document is written here as in createChapterAccessGrant, so this and the GroupDeleted consumer conflict and
 * one of them sees the other: either the tombstone is seen here, or GroupDeleted runs after and removes the grant.
 */
async function groupDeleted(db: Db, grant: ProjectedCourseGrant, session: ClientSession): Promise<boolean> {
  if (grant.target.type !== 'group' || grant.target.groupId === undefined) return false;
  const guard = await db
    .collection<GroupGuardDocument>(GROUP_GUARDS_COLLECTION)
    .findOneAndUpdate(
      { _id: grant.target.groupId },
      { $set: { expiresAt: new Date(Date.now() + GROUP_GUARD_TTL_MS) }, $setOnInsert: { deletedAtVersion: null } },
      { upsert: true, returnDocument: 'after', session },
    );
  return guard !== null && guard.deletedAtVersion !== null;
}

/** GroupDeleted (CRS-020): the group's grants leave every course projection too, so no later event brings them back. */
export async function forgetGroupInCourses(db: Db, groupId: string, session: ClientSession): Promise<void> {
  await projections(db).updateMany(
    { 'grants.target.groupId': groupId },
    { $pull: { grants: { 'target.type': 'group', 'target.groupId': groupId } as never } },
    { session },
  );
}

/**
 * The inherited grants a chapter with owner `ownerId` gets from one course (CRS-026): every grant of the course when the
 * chapter is in it and its owner is a course owner; else only the grants an admin created. Ids are the course grant's
 * (one inherited grant per course grant and chapter), so a recomputation yields the same grants.
 */
export function inheritedGrants(p: CourseProjectionDocument, chapterId: string, ownerId: string | null) {
  if (p.deletedAtVersion !== null || !p.chapterIds.includes(chapterId)) return [];
  const ownersChapter = ownerId !== null && p.ownerIds.includes(ownerId);
  return p.grants
    .filter((g) => g.createdByAdmin || ownersChapter)
    .map((g): AccessGrantDocument => ({
      id: g.grantId,
      target: g.target,
      validFrom: g.validFrom,
      validTo: g.validTo,
      origin: { type: 'course', courseId: p._id, courseGrantId: g.grantId },
      creatorId: g.creatorId,
      created: g.created,
    }));
}

/**
 * Replaces the inherited grants of one course on one chapter with `desired`, keeping every other grant, and bumps
 * `courseSync` (the write that makes concurrent deciders conflict, see the module comment). The grants are a literal
 * (`$literal`): a target id beginning with `$` is data, never a field path.
 */
async function setInherited(
  db: Db,
  chapterId: string,
  courseId: string,
  desired: readonly AccessGrantDocument[],
  session: ClientSession,
): Promise<void> {
  await chapters(db).updateOne(
    { _id: chapterId },
    [
      {
        $set: {
          accessGrants: {
            $concatArrays: [
              {
                $filter: {
                  input: '$accessGrants',
                  cond: {
                    $not: [
                      {
                        $and: [
                          { $eq: ['$$this.origin.type', 'course'] },
                          { $eq: ['$$this.origin.courseId', { $literal: courseId }] },
                        ],
                      },
                    ],
                  },
                },
              },
              { $literal: desired },
            ],
          },
          courseSync: { $add: [{ $ifNull: ['$courseSync', 0] }, 1] },
        },
      },
    ],
    { session },
  );
}

/**
 * Recomputes the inherited grants of a course on every chapter that is in it, was in it before the event (`before`) or
 * still holds a grant of it (a removed chapter, a deleted course). Each of them is written (courseSync) even when its
 * grants stay the same: that write is what makes a concurrent changeChapterOwner conflict. Grants are not the
 * chapter's content: its version does not change (as createGrant).
 */
async function reconcileCourse(
  db: Db,
  p: CourseProjectionDocument,
  before: readonly string[],
  session: ClientSession,
): Promise<void> {
  const docs = await chapters(db)
    .find(
      {
        $or: [{ _id: { $in: [...new Set([...p.chapterIds, ...before])] } }, { 'accessGrants.origin.courseId': p._id }],
      },
      { projection: { ownerId: 1 }, session },
    )
    .toArray();
  for (const doc of docs) await setInherited(db, doc._id, p._id, inheritedGrants(p, doc._id, doc.ownerId), session);
}

/**
 * changeChapterOwner (CRS-029, S1): the chapter's inherited grants from every course that holds it, recomputed for its
 * new owner, in the owner change's transaction (`chapter` is the document that transaction wrote).
 */
export async function reconcileChapter(
  db: Db,
  chapter: Pick<ChapterDocument, '_id' | 'ownerId' | 'accessGrants'>,
  session: ClientSession,
): Promise<void> {
  const holding = new Set(
    chapter.accessGrants.flatMap((g) => (g.origin.type === 'course' && g.origin.courseId ? [g.origin.courseId] : [])),
  );
  const courses = await projections(db)
    .find({ $or: [{ chapterIds: chapter._id }, { _id: { $in: [...holding] } }] }, { session })
    .toArray();
  for (const id of holding) if (!courses.some((c) => c._id === id)) courses.push(emptyProjection(id));
  for (const p of courses) {
    // A grant to a group deleted meanwhile is not written out: groupDeleted writes the group's guard, so this and a
    // concurrent GroupDeleted (which pulls the grant only from the projection and the chapters holding it) conflict.
    const grants: ProjectedCourseGrant[] = [];
    for (const g of p.grants) if (!(await groupDeleted(db, g, session))) grants.push(g);
    await setInherited(
      db,
      chapter._id,
      p._id,
      inheritedGrants({ ...p, grants }, chapter._id, chapter.ownerId),
      session,
    );
  }
}
