import 'reflect-metadata';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { CourseChapterDirectory } from '../../../src/modules/courses/ports';
import { client, COLLECTIONS, expectShape, startHarness, type Harness, type Who } from './courses.fixture';

// A student's own groups (listMyGroups, CRS-046) and what joining a group opened (GroupJoinResult, CRS-047), #1057.

let h: Harness;
let c: ReturnType<typeof client>;

beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), captureLogger().logger, { testDatabase, createTestIssuer, testConfig });
  c = client(h);
});
afterAll(async () => {
  await h.app.close();
  await h.t.close();
});
beforeEach(async () => {
  for (const name of [...COLLECTIONS, 'courses_join_attempts']) await h.t.db.collection(name).deleteMany({});
});

afterEach(() => vi.restoreAllMocks());

const alice: Who = () => c.personas.alice();
const dana: Who = () => c.personas.dana();
const bart: Who = () => c.personas.bart();
const erik: Who = () => c.personas.erik();

const codeOf = async (groupId: string): Promise<string> => {
  const res = await c.call('post', `/api/groups/${groupId}/join-code`, alice, {
    validTo: new Date(Date.now() + 3_600_000).toISOString(),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.code as string;
};
const join = (code: string, who: Who) => c.call('post', '/api/groups/join', who, { code });

describe('CRS-046: a member sees their own groups, each with the owner’s name', () => {
  it('lists only the caller’s memberships, with id, name and ownerName and nothing else', async () => {
    await c.signIn(alice, dana, bart, erik);
    const mine = await c.group(alice, ['bart']);
    await c.group(dana, ['erik']);
    const res = await c.call('get', '/api/groups/memberships', bart);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ elements: [{ id: mine, name: 'Skupina', ownerName: 'Alice Nováková' }] });
    expectShape('course.yaml#/components/schemas/GroupMembershipList', res.body);
  });

  it('gives at most 100', async () => {
    await c.signIn(alice, bart);
    const groupId = await c.group(alice, ['bart']);
    const groups = h.t.db.collection<{ _id: string }>('courses_groups');
    const one = (await groups.findOne({ _id: groupId }))!;
    await groups.insertMany(Array.from({ length: 100 }, (_, i) => ({ ...one, _id: `copy-${i}` })));
    const res = await c.call('get', '/api/groups/memberships', bart);
    expect(res.body.elements).toHaveLength(100);
    expectShape('course.yaml#/components/schemas/GroupMembershipList', res.body);
  });
});

describe('CRS-047: joining says whose group it is and what it opened to the caller', () => {
  it('gives the published chapters and courses granted to the group, and no draft or ungranted ones', async () => {
    await c.signIn(alice, erik);
    const granted = await c.chapter(alice, 'Lebka');
    const inCourse = await c.chapter(alice, 'Páteř');
    await c.chapter(alice, 'Jiná');
    const groupId = await c.group(alice, []);
    const direct = await c.call('post', `/api/chapters/${granted}/access-grants`, alice, {
      target: { type: 'group', groupId },
    });
    expect(direct.status, JSON.stringify(direct.body)).toBe(201);
    const course = await c.course(alice, 'Anatomie', [inCourse]);
    await c.course(alice, 'Cizí kurz', [await c.chapter(alice, 'Ruka')]);
    await c.grant(course, alice, { type: 'group', groupId });
    await c.deliver();
    const res = await join(await codeOf(groupId), erik);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({
      groupId,
      name: 'Skupina',
      ownerName: 'Alice Nováková',
      chapters: [
        { id: granted, name: 'Lebka' },
        { id: inCourse, name: 'Páteř' },
      ],
      courses: [{ id: course, name: 'Anatomie' }],
    });
    expectShape('course.yaml#/components/schemas/GroupJoinResult', res.body);
  });

  it('a group that opened nothing yet gives two empty lists', async () => {
    await c.signIn(alice, erik);
    const groupId = await c.group(alice, []);
    const res = await join(await codeOf(groupId), erik);
    expect([res.body.chapters, res.body.courses]).toEqual([[], []]);
  });

  const groupGrant = async (chapterId: string, groupId: string) => {
    const res = await c.call('post', `/api/chapters/${chapterId}/access-grants`, alice, {
      target: { type: 'group', groupId },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  };
  /** Moves the group's grant out of its time, which the API would not write. */
  const retime = async (collection: string, id: string, bounds: { validFrom?: Date; validTo?: Date }) => {
    const set = Object.fromEntries(Object.entries(bounds).map(([k, v]) => [`accessGrants.$[g].${k}`, v]));
    const done = await h.t.db
      .collection<{ _id: string }>(collection)
      .updateOne({ _id: id }, { $set: set }, { arrayFilters: [{ 'g.target.type': 'group' }] });
    expect(done.modifiedCount).toBe(1);
  };
  const past = new Date(Date.now() - 3_600_000);
  const future = new Date(Date.now() + 3_600_000);

  it('leaves out an expired or a future access and a course without a readable chapter', async () => {
    await c.signIn(alice, erik);
    const groupId = await c.group(alice, []);
    // Readable by everyone signed in, so only the time of the group's grant keeps them out.
    const expired = await c.chapter(alice, 'Prošlá', 'all');
    await groupGrant(expired, groupId);
    await retime('chapters', expired, { validTo: past });
    const later = await c.chapter(alice, 'Budoucí', 'all');
    await groupGrant(later, groupId);
    await retime('chapters', later, { validFrom: future });
    // Their grants are not delivered to the chapters: only the courses' own conditions decide.
    const over = await c.course(alice, 'Prošlý kurz', [expired]);
    await c.grant(over, alice, { type: 'group', groupId });
    await retime('courses_courses', over, { validTo: past });
    const coming = await c.course(alice, 'Budoucí kurz', [later]);
    await c.grant(coming, alice, { type: 'group', groupId });
    await retime('courses_courses', coming, { validFrom: future });
    const closed = await c.course(alice, 'Nečitelný kurz', [await c.chapter(alice, 'Zavřená')]);
    await c.grant(closed, alice, { type: 'group', groupId });
    const res = await join(await codeOf(groupId), erik);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect([res.body.chapters, res.body.courses]).toEqual([[], []]);
  });

  it('a teacher who joins is not given a draft they may read as its co-author', async () => {
    await c.signIn(alice, dana);
    const groupId = await c.group(alice, []);
    const draft = await c.chapter(alice, 'Koncept', 'draft');
    await c.share(draft, alice, 'dana', 'edit');
    await groupGrant(draft, groupId);
    const published = await c.chapter(alice, 'Lebka');
    await groupGrant(published, groupId);
    expect(await c.reads(dana, draft)).toBe(200);
    const res = await join(await codeOf(groupId), dana);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.chapters).toEqual([{ id: published, name: 'Lebka' }]);
  });

  it('a join stands when what it opened cannot be read: 200 with the lists marked as not read', async () => {
    await c.signIn(alice, erik);
    const groupId = await c.group(alice, []);
    vi.spyOn(h.app.get(CourseChapterDirectory, { strict: false }), 'openedToGroup').mockRejectedValue(
      new Error('directory down'),
    );
    const res = await join(await codeOf(groupId), erik);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ groupId, name: 'Skupina', ownerName: null, chapters: null, courses: null });
    expectShape('course.yaml#/components/schemas/GroupJoinResult', res.body);
    const mine = await c.call('get', '/api/groups/memberships', erik);
    expect(mine.body.elements).toHaveLength(1);
  });
});
