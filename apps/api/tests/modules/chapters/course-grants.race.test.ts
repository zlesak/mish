import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MongoError, type ClientSession, type Db, type MongoClient } from 'mongodb';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import {
  applyCourseEvent,
  forgetGroupInCourses,
  reconcileChapter,
  type CourseEvent,
} from '../../../src/modules/chapters/course-grants';
import { writeCollaborators } from '../../../src/modules/chapters/chapter-collaborators';

// S1 by a deterministic interleaving (DEVCR-PV-3 MAJOR-1, MINOR-1): changeChapterOwner(X dana → alice, an owner of the
// granted course C) ‖ a course event the consumer applies meanwhile. changeChapterOwner reads X first (its snapshot),
// the consumer commits, then changeChapterOwner writes the owner and recomputes X from its (stale) snapshot of the
// projection. Every consumer transaction writes (courseSync) each chapter it reconciles, including the chapters that
// just left the course, so the owner change hits a write conflict and is retried on the new projection: no
// interleaving leaves X with a grant of a deleted course, of a course it left, or a revoked one.

let t: TestDatabase;
beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  for (const name of ['chapters', 'chapters_courses', 'chapters_groups']) await t.db.createCollection(name);
});
afterAll(async () => t.close());
beforeEach(async () => {
  for (const name of ['chapters', 'chapters_courses', 'chapters_groups']) await t.db.collection(name).deleteMany({});
});

const grant = {
  grantId: 'g1',
  target: { type: 'user', userId: 'bart' } as { type: 'user' | 'group'; userId?: string; groupId?: string },
  validFrom: null,
  validTo: null,
  createdByAdmin: false,
  creatorId: 'alice',
  created: new Date(),
};

async function inTx(client: MongoClient, work: (s: ClientSession) => Promise<void>): Promise<void> {
  const s = client.startSession();
  try {
    await s.withTransaction(() => work(s));
  } finally {
    await s.endSession();
  }
}

const chapters = (db: Db) =>
  db.collection<{ _id: string; ownerId: string; accessGrants: { id: string }[] }>('chapters');

/** The steps of changeChapterOwner after its read: write the owner, recompute X from the projection. */
async function ownerChange(db: Db, s: ClientSession, chapter: string): Promise<void> {
  await chapters(db).updateOne({ _id: chapter }, { $set: { ownerId: 'alice' }, $inc: { version: 1 } }, { session: s });
  await reconcileChapter(db, { _id: chapter, ownerId: 'alice', accessGrants: [] }, s);
}

async function race(late: CourseEvent | ((s: ClientSession) => Promise<void>), target = grant.target) {
  const { db, client } = t;
  const course = typeof late === 'function' ? 'c-group' : late.courseId;
  const chapter = 'x';
  await chapters(db).insertOne({ _id: chapter, ownerId: 'dana', accessGrants: [], version: 1 } as never);
  await inTx(client, (s) =>
    applyCourseEvent(
      db,
      { type: 'CourseChaptersChanged', courseId: course, version: 1, chapterIds: [chapter], ownerIds: ['alice'] },
      s,
    ),
  );
  await inTx(client, (s) =>
    applyCourseEvent(
      db,
      {
        type: 'CourseAccessGranted',
        courseId: course,
        version: 2,
        grant: { ...grant, target },
        chapterIds: [chapter],
        ownerIds: ['alice'],
      },
      s,
    ),
  );
  expect((await chapters(db).findOne({ _id: chapter }))?.accessGrants).toEqual([]);

  // changeChapterOwner's transaction reads X (its snapshot) ...
  const s2 = client.startSession();
  s2.startTransaction();
  await chapters(db).findOne({ _id: chapter }, { session: s2 });
  // ... the consumer applies the late event and commits ...
  await inTx(client, (s) => (typeof late === 'function' ? late(s) : applyCourseEvent(db, late, s)));
  // ... changeChapterOwner writes from its snapshot and tries to commit.
  let conflict = false;
  try {
    await ownerChange(db, s2, chapter);
    await s2.commitTransaction();
  } catch (error) {
    if (!(error instanceof MongoError) || !error.hasErrorLabel('TransientTransactionError')) throw error;
    conflict = true;
    await s2.abortTransaction().catch(() => undefined);
  } finally {
    await s2.endSession();
  }
  const raced = (await chapters(db).findOne({ _id: chapter }))!.accessGrants.map((g) => g.id);
  // withTransaction retries the owner change on the new projection.
  if (conflict) await inTx(client, (s) => ownerChange(db, s, chapter));
  const retried = (await chapters(db).findOne({ _id: chapter }))!.accessGrants.map((g) => g.id);
  return { conflict, raced, retried };
}

describe('S1: changeChapterOwner ‖ a course event (deterministic interleaving)', () => {
  it('CourseDeleted → the owner change conflicts; X never holds the deleted course’s grant', async () => {
    expect(await race({ type: 'CourseDeleted', courseId: 'c1', version: 3 })).toEqual({
      conflict: true,
      raced: [],
      retried: [],
    });
  });

  it('CourseChaptersChanged without X → the owner change conflicts; X never holds the grant of a course it left', async () => {
    expect(
      await race({ type: 'CourseChaptersChanged', courseId: 'c2', version: 3, chapterIds: [], ownerIds: ['alice'] }),
    ).toEqual({ conflict: true, raced: [], retried: [] });
  });

  it('CourseAccessRevoked → the owner change conflicts (courseSync); X never holds the revoked grant', async () => {
    expect(await race({ type: 'CourseAccessRevoked', courseId: 'c3', version: 3, grantId: 'g1' })).toEqual({
      conflict: true,
      raced: [],
      retried: [],
    });
  });

  it('GroupDeleted of the grant’s group → the owner change conflicts (group guard); X never holds the grant', async () => {
    // The steps of ChaptersService.removeGroupGrants (the GroupDeleted consumer).
    const groupDeleted = async (s: ClientSession) => {
      await t.db
        .collection('chapters_groups')
        .updateOne({ _id: 'grp' as never }, { $max: { deletedAtVersion: 2 } }, { upsert: true, session: s });
      await chapters(t.db).updateMany(
        { 'accessGrants.target.groupId': 'grp' },
        { $pull: { accessGrants: { 'target.groupId': 'grp' } as never } },
        { session: s },
      );
      await forgetGroupInCourses(t.db, 'grp', s);
    };
    expect(await race(groupDeleted, { type: 'group', groupId: 'grp' })).toEqual({
      conflict: true,
      raced: [],
      retried: [],
    });
  });

  it('control: CourseChaptersChanged keeping X → after the retry X inherits (alice owns the course)', async () => {
    expect(
      await race({ type: 'CourseChaptersChanged', courseId: 'c4', version: 3, chapterIds: ['x'], ownerIds: ['alice'] }),
    ).toEqual({ conflict: true, raced: [], retried: ['g1'] });
  });
});

// T-B9-11 (ADR 0010 R102, CRS-037): taking a share away ‖ a CourseAccessGranted of that collaborator. Both write the
// chapter (the collaborators and courseSync, the inherited grants and courseSync), so whichever goes second conflicts
// and is retried on the other's result: X never keeps a grant of a teacher whose share was taken away.
describe('T-B9-11: removing a share ‖ a course grant of the collaborator (deterministic interleaving)', () => {
  const withShare = {
    _id: 'x',
    ownerId: 'dana',
    collaborators: [{ userId: 'alice', right: 'share' }],
    accessGrants: [],
  };
  const granted: CourseEvent = {
    type: 'CourseAccessGranted',
    courseId: 'c5',
    version: 2,
    grant,
    chapterIds: ['x'],
    ownerIds: ['alice'],
  };
  /** ChaptersService.deleteCollaborator after its read and check: its own write step (`writeCollaborators`). */
  async function unshare(db: Db, s: ClientSession): Promise<void> {
    await writeCollaborators(db, 'x', [], s);
  }
  async function setUp(): Promise<void> {
    await chapters(t.db).insertOne({ ...withShare, version: 1 } as never);
    await inTx(t.client, (s) =>
      applyCourseEvent(
        t.db,
        { type: 'CourseChaptersChanged', courseId: 'c5', version: 1, chapterIds: ['x'], ownerIds: ['alice'] },
        s,
      ),
    );
  }
  const held = async () => (await chapters(t.db).findOne({ _id: 'x' }))!.accessGrants.map((g) => g.id);
  /** Runs `second` in a transaction that read X before `first` committed; retries it once on a write conflict. */
  async function interleave(first: (s: ClientSession) => Promise<void>, second: (s: ClientSession) => Promise<void>) {
    const s2 = t.client.startSession();
    s2.startTransaction();
    await chapters(t.db).findOne({ _id: 'x' }, { session: s2 });
    await inTx(t.client, first);
    let conflict = false;
    try {
      await second(s2);
      await s2.commitTransaction();
    } catch (error) {
      if (!(error instanceof MongoError) || !error.hasErrorLabel('TransientTransactionError')) throw error;
      conflict = true;
      await s2.abortTransaction().catch(() => undefined);
    } finally {
      await s2.endSession();
    }
    const raced = await held();
    if (conflict) await inTx(t.client, second);
    return { conflict, raced, retried: await held() };
  }

  it('the grant commits while the removal is open → the removal conflicts, its retry takes the grant away', async () => {
    await setUp();
    const result = await interleave(
      (s) => applyCourseEvent(t.db, granted, s),
      (s) => unshare(t.db, s),
    );
    expect(result).toEqual({ conflict: true, raced: ['g1'], retried: [] });
  });

  it('the removal commits while the grant is open → the grant conflicts, its retry writes nothing to X', async () => {
    await setUp();
    const result = await interleave(
      (s) => unshare(t.db, s),
      (s) => applyCourseEvent(t.db, granted, s),
    );
    expect(result).toEqual({ conflict: true, raced: [], retried: [] });
  });

  it('control: the share kept → the grant reaches X', async () => {
    await setUp();
    await inTx(t.client, (s) => applyCourseEvent(t.db, granted, s));
    expect(await held()).toEqual(['g1']);
  });
});
