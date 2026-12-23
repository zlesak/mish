import 'reflect-metadata';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { DomainEventPublisher } from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { CoursesService } from '../../../src/modules/courses/courses.service';
import { GroupsService } from '../../../src/modules/courses/groups.service';
import { afterNextRead, audited, deniedEntities, holdAfterPublish, onCollection } from '../../shared/write-races';
import { client, COLLECTIONS, startHarness, type Harness, type Who } from './courses.fixture';

// Course writes against a change that lands between the guard's read and the write, or while the write's transaction
// is open: deletion of a group (CRS-020), removal of a course owner, deletion of the course.

let h: Harness;
let c: ReturnType<typeof client>;
const log = captureLogger();
/** Audit entries count from here: the start of the test, moved past the concurrent change. */
let mark = 0;

beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), log.logger, { testDatabase, createTestIssuer, testConfig });
  c = client(h);
});
afterAll(async () => {
  await h.app.close();
  await h.t.close();
});
beforeEach(async () => {
  for (const name of COLLECTIONS) await h.t.db.collection(name).deleteMany({});
  mark = log.raw().length;
});
afterEach(() => vi.restoreAllMocks());

const alice: Who = () => c.personas.alice();
const dana: Who = () => c.personas.dana();
const carol: Who = () => c.personas.carol();
const bart: Who = () => c.personas.bart();

interface Doc {
  _id: string;
  version: number;
  ownerId?: string;
  accessGrants: { id: string; target: { type: string; groupId?: string }; origin?: { type: string } }[];
}
const docs = (name: 'chapters' | 'courses_courses') => h.t.db.collection<Doc>(name);
const courseDoc = (id: string) => docs('courses_courses').findOne({ _id: id });
const events = (type: string) => h.t.db.collection('kit_outbox').countDocuments({ 'envelope.type': type });
const audit = () => audited(log.raw().slice(mark));
/** `afterNextRead`, the audit counted from after the change. */
const changedAfterRead = (service: { get(id: string): Promise<unknown> }, change: () => Promise<unknown>) =>
  afterNextRead(service, async () => {
    await change();
    mark = log.raw().length;
  });

// ---------------------------------------------------------------------------------------------- group deletion (#529)

describe('CRS-020: a course grant and the deletion of its group, every order', () => {
  const setup = async () => {
    await c.signIn(alice, bart);
    const chapterId = await c.chapter(alice, 'A');
    const courseId = await c.course(alice, 'K', [chapterId]);
    const groupId = await c.group(alice, ['bart']);
    return { courseId, groupId };
  };
  const grant = (courseId: string, groupId: string) =>
    c.call('post', `/api/courses/${courseId}/access-grants`, alice, { target: { type: 'group', groupId } });
  const remove = (groupId: string) => c.call('delete', `/api/groups/${groupId}`, alice);
  const refused = [422, [{ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' }]];

  it('the deletion commits between the group’s read and the grant’s write → 422 GROUP_NOT_FOUND, nothing written', async () => {
    const { courseId, groupId } = await setup();
    changedAfterRead(h.app.get(GroupsService), async () => expect((await remove(groupId)).status).toBe(204));
    const res = await grant(courseId, groupId);
    expect([res.status, res.body.errors]).toEqual(refused);
    expect((await courseDoc(courseId))!.accessGrants).toEqual([]);
    expect(await events('CourseAccessGranted')).toBe(0);
    expect(audit()).toEqual([]);
  });

  it('the grant writes while the deletion’s transaction is open → it waits for it, then 422, no grant', async () => {
    const { courseId, groupId } = await setup();
    const deletion = holdAfterPublish(h.app.get(DomainEventPublisher), 'GroupDeleted');
    const deleting = remove(groupId).then((r) => r);
    await deletion.reached;
    const writes = onCollection(h.app.get(GroupsService), 'updateOne');
    let answered = false;
    const granting = grant(courseId, groupId).then((r) => ((answered = true), r));
    // Either the grant conflicts with the open deletion and is retried, or it answers without having seen it.
    await vi.waitFor(() => expect(answered || writes.seen.calls >= 2).toBe(true), { timeout: ciMs(10_000) });
    deletion.release();
    const [res, deleted] = await Promise.all([granting, deleting]);
    expect(deleted.status).toBe(204);
    expect([res.status, res.body.errors]).toEqual(refused);
    expect((await courseDoc(courseId))!.accessGrants).toEqual([]);
    expect(await events('CourseAccessGranted')).toBe(0);
  });

  it('the deletion runs while the grant’s transaction is open → it waits for it, then removes the grant', async () => {
    const { courseId, groupId } = await setup();
    const granted = holdAfterPublish(h.app.get(DomainEventPublisher), 'CourseAccessGranted');
    const granting = grant(courseId, groupId).then((r) => r);
    await granted.reached;
    const writes = onCollection(h.app.get(GroupsService), 'findOneAndDelete');
    let answered = false;
    const deleting = remove(groupId).then((r) => ((answered = true), r));
    await vi.waitFor(() => expect(answered || writes.seen.calls >= 2).toBe(true), { timeout: ciMs(10_000) });
    granted.release();
    const [res, deleted] = await Promise.all([granting, deleting]);
    expect([res.status, deleted.status]).toEqual([201, 204]);
    expect((await courseDoc(courseId))!.accessGrants).toEqual([]);
    expect(await events('CourseAccessGranted')).toBe(1);
    expect(await events('GroupDeleted')).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------------- course owners

describe('the permission on a course is decided again on the course the write reads', () => {
  const setup = async () => {
    await c.signIn(alice, dana, bart);
    const chapterId = await c.chapter(alice, 'A');
    const courseId = await c.course(alice, 'K', [chapterId]);
    const grantId = await c.grant(courseId, alice, { type: 'user', userId: 'bart' });
    return { chapterId, courseId, grantId, version: (await courseDoc(courseId))!.version };
  };
  const toDana = async (courseId: string, chapterId: string, version: number) => {
    const body = { name: 'K', chapterIds: [chapterId], state: 'published', ownerIds: ['dana'], version };
    expect((await c.call('put', `/api/courses/${courseId}`, carol, body)).status).toBe(200);
  };
  const operations = {
    'course.grant': (courseId: string) =>
      c.call('post', `/api/courses/${courseId}/access-grants`, alice, { target: { type: 'all-authenticated' } }),
    'course.revoke': (courseId: string, grantId: string) =>
      c.call('delete', `/api/courses/${courseId}/access-grants/${grantId}`, alice),
    'course.delete': (courseId: string) => c.call('delete', `/api/courses/${courseId}`, alice),
  };
  const unchanged = async (courseId: string, grantId: string) => {
    expect((await courseDoc(courseId))?.accessGrants.map((g) => g.id)).toEqual([grantId]);
    expect(await events('CourseAccessGranted')).toBe(1);
    expect(await events('CourseAccessRevoked')).toBe(0);
    expect(await events('CourseDeleted')).toBe(0);
  };

  it.each(['course.grant', 'course.revoke', 'course.delete'] as const)(
    'an owner removed after the load → %s is 403, nothing written or published, audited denied',
    async (action) => {
      const { chapterId, courseId, grantId, version } = await setup();
      changedAfterRead(h.app.get(CoursesService), () => toDana(courseId, chapterId, version));
      const res = await operations[action](courseId, grantId);
      expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
      await unchanged(courseId, grantId);
      expect(audit()).toEqual([`${action}:denied`]);
      expect(deniedEntities(log.raw().slice(mark))).toEqual([['course', courseId, 'K']]);
    },
  );

  it('an owner removal commits while the grant’s transaction is open → it is retried and 403, audited once', async () => {
    const { chapterId, courseId, grantId, version } = await setup();
    const write = onCollection(h.app.get(CoursesService), 'findOneAndUpdate', true);
    const writing = operations['course.grant'](courseId).then((r) => r);
    await write.reached;
    await toDana(courseId, chapterId, version);
    mark = log.raw().length;
    write.release();
    const res = await writing;
    expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
    await unchanged(courseId, grantId);
    expect(audit()).toEqual(['course.grant:denied']);
  });

  it('an owner removed after the load → her update over the new version is 409, the owners stay', async () => {
    const { chapterId, courseId, version } = await setup();
    changedAfterRead(h.app.get(CoursesService), () => toDana(courseId, chapterId, version));
    const body = { name: 'Zpět', chapterIds: [chapterId], state: 'published', version: version + 1 };
    const res = await c.call('put', `/api/courses/${courseId}`, alice, body);
    expect([res.status, res.body.code, res.body.params]).toEqual([
      409,
      'VERSION_CONFLICT',
      { currentVersion: version + 1 },
    ]);
    expect(await courseDoc(courseId)).toMatchObject({ name: 'K', ownerIds: ['dana'], version: version + 1 });
  });

  it.each(['course.grant', 'course.revoke', 'course.delete'] as const)(
    'the course is deleted after the load → %s is 404, nothing audited',
    async (action) => {
      const { courseId, grantId } = await setup();
      changedAfterRead(h.app.get(CoursesService), async () =>
        expect((await c.call('delete', `/api/courses/${courseId}`, carol)).status).toBe(204),
      );
      const res = await operations[action](courseId, grantId);
      expect(res.status).toBe(404);
      expect(audit()).toEqual([]);
    },
  );
});
