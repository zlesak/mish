import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { UsersPublicApi } from '../../../src/modules/users';
import { client, COLLECTIONS, expectShape, startHarness, type Harness, type Who } from './courses.fixture';

// Whose things are (issue #1062): who manages a course or a chapter reads the name and owner of another's group and
// the names of students in its accesses; who may edit a thing reads in a save conflict who saved it last.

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
  for (const name of COLLECTIONS) await h.t.db.collection(name).deleteMany({});
});

const alice: Who = () => c.personas.alice();
const dana: Who = () => c.personas.dana();
const carol: Who = () => c.personas.carol();
const bart: Who = () => c.personas.bart();
const fero: Who = () => c.bearer('fero', ['teacher'], { name: 'Fero Učitel' })();

const GRANT_KEYS = ['created', 'creatorId', 'id', 'target'];
const COURSE_KEYS = [...GRANT_KEYS, 'courseId', 'creatorName', 'createdByAdmin', 'unreachedChapterIds'];
const CHAPTER_KEYS = [...GRANT_KEYS, 'chapterId', 'origin', 'active'];
const keys = (list: readonly string[]) => [...list, 'validFrom', 'validTo'].sort();

type Grant = Record<string, unknown> & { id: string; target: { type: string } };

/** A course of alice with dana as co-owner, a group of each of them, bart and an unknown user in its accesses. */
async function shared() {
  await c.signIn(alice, dana, bart, fero);
  const a = await c.chapter(alice, 'A');
  await c.share(a, alice, 'dana');
  const course = await c.course(alice, 'K', [a], false);
  const put = await c.call('put', `/api/courses/${course}`, alice, {
    name: 'K',
    chapterIds: [a],
    ownerIds: ['alice', 'dana'],
    state: 'published',
    version: 1,
  });
  expect(put.status, JSON.stringify(put.body)).toBe(200);
  const mine = await c.group(alice, ['bart']);
  const hers = await c.group(dana, ['bart']);
  await c.grant(course, alice, { type: 'group', groupId: mine });
  await c.grant(course, dana, { type: 'group', groupId: hers });
  await c.grant(course, carol, { type: 'user', userId: 'bart' });
  await c.grant(course, alice, { type: 'user', userId: 'nikdo' });
  await c.deliver();
  return { a, course, mine, hers };
}

describe('CRS-019: the accesses name another’s group and its owner to who manages the thing', () => {
  it('a course: exact fields, the owner only of another’s group; students by name', async () => {
    const { course, hers } = await shared();
    const res = await c.call('get', `/api/courses/${course}/access-grants`, alice);
    expect(res.status).toBe(200);
    const grants = res.body as Grant[];
    for (const g of grants) expectShape('course.yaml#/components/schemas/CourseAccessGrant', g);
    expect(grants.map((g) => Object.keys(g).sort())).toEqual([
      keys([...COURSE_KEYS, 'groupName']),
      keys([...COURSE_KEYS, 'groupName', 'groupOwnerName']),
      keys([...COURSE_KEYS, 'userName']),
      keys([...COURSE_KEYS, 'userName']),
    ]);
    expect(grants.map((g) => [g['groupName'], g['groupOwnerName'], g['userName']])).toEqual([
      ['Skupina', undefined, undefined],
      ['Skupina', 'Dana Učitelka', undefined],
      [undefined, undefined, 'Bart Student'],
      [undefined, undefined, null],
    ]);
    // Nothing else of the group, and the group itself stays unknown to her.
    expect(res.body.map((g: Grant) => g.target)[1]).toEqual({ type: 'group', groupId: hers });
    expect(JSON.stringify(res.body)).not.toMatch(/memberIds|memberCount|joinCode|description/);
    expect((await c.call('get', `/api/groups/${hers}`, alice)).status).toBe(404);
    expect(
      (
        await c.call('post', `/api/courses/${course}/access-grants`, alice, {
          target: { type: 'group', groupId: hers },
        })
      ).status,
    ).toBe(422);
    expect((await c.call('get', '/api/groups', alice)).body.total).toBe(1);
  });

  it('a chapter: the inherited access says the same; an owner no longer known is null', async () => {
    const { a, hers } = await shared();
    const names = async () => {
      const res = await c.call('get', `/api/chapters/${a}/access-grants`, alice);
      expect(res.status).toBe(200);
      const group = (res.body as Grant[]).find((g) => (g.target as { groupId?: string }).groupId === hers)!;
      for (const g of res.body) expectShape('chapter.yaml#/components/schemas/ChapterAccessGrant', g);
      expect(Object.keys(group).sort()).toEqual(keys([...CHAPTER_KEYS, 'groupName', 'groupOwnerName']));
      return [group['groupName'], group['groupOwnerName']];
    };
    // dana's group reaches the chapter through the course: she has the right `share` to it.
    expect(await names()).toEqual(['Skupina', 'Dana Učitelka']);
    // An owner who is not among the known users (erased).
    await h.t.db.collection<{ _id: string }>('courses_groups').updateOne({ _id: hers }, { $set: { ownerId: 'nikdo' } });
    expect(await names()).toEqual(['Skupina', null]);
  });

  it('a teacher who does not manage the thing and a student get no grants, so no names', async () => {
    const { a, course } = await shared();
    for (const who of [fero, bart]) {
      for (const url of [`/api/courses/${course}/access-grants`, `/api/chapters/${a}/access-grants`]) {
        const res = await c.call('get', url, who);
        expect(res.status, url).toBe(403);
        expect(JSON.stringify(res.body)).not.toMatch(/Skupina|Učitelka|Bart Student/);
      }
      const view = await c.call('get', `/api/courses/${course}`, who);
      expect(JSON.stringify(view.body)).not.toMatch(/groupName|groupOwnerName|userName/);
    }
  });
});

describe('a save conflict names who saved last', () => {
  const course = { name: 'K', chapterIds: [] as string[], state: 'draft' as const };

  it('a course: a colleague by name, oneself as oneself, nobody where not stored or not known', async () => {
    await c.signIn(alice, dana);
    const id = await c.course(alice, 'K', [], false);
    const put = (who: Who, version: number, over: Record<string, unknown> = {}) =>
      c.call('put', `/api/courses/${id}`, who, { ...course, ...over, version });
    expect((await put(alice, 1, { ownerIds: ['alice', 'dana'] })).status).toBe(200);
    expect((await put(dana, 2)).status).toBe(200);

    const other = await put(alice, 2);
    expect([other.status, other.body.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect(other.body.params).toEqual({ currentVersion: 3, savedByName: 'Dana Učitelka' });
    expect(other.body).not.toHaveProperty('savedBy');
    expect((await put(dana, 2)).body.params).toEqual({ currentVersion: 3, savedBySelf: true });
    // Who may not edit gets no answer about versions at all.
    const foreign = await put(fero, 2);
    expect(foreign.status).toBe(403);
    expect(JSON.stringify(foreign.body)).not.toContain('Dana');

    // Who saved is not among the known users (erased).
    await h.t.db
      .collection<{ _id: string }>('courses_courses')
      .updateOne({ _id: id }, { $set: { 'lastSave.by': 'nikdo' } });
    expect((await put(alice, 2)).body.params).toEqual({ currentVersion: 3 });
    // A write that stored nobody (the field is of an older version).
    await h.t.db.collection<{ _id: string }>('courses_courses').updateOne({ _id: id }, { $inc: { version: 1 } });
    expect((await put(alice, 2)).body.params).toEqual({ currentVersion: 4 });
  });

  it('a name that cannot be read: the same 409 without it, never a 5xx', async () => {
    await c.signIn(alice, dana);
    const id = await c.group(alice, []);
    const put = (who: Who, version: number) =>
      c.call('put', `/api/groups/${id}`, who, { name: 'Jiná', description: null, version });
    expect((await put(carol, 1)).status).toBe(200);
    const read = vi.spyOn(h.app.get(UsersPublicApi), 'displayNames').mockRejectedValue(new Error('users unread'));
    try {
      const res = await put(alice, 1);
      expect([res.status, res.body.code, res.body.params]).toEqual([409, 'VERSION_CONFLICT', { currentVersion: 2 }]);
    } finally {
      read.mockRestore();
    }
  });

  it('a group: the admin who handed it over or renamed it', async () => {
    await c.signIn(alice, dana, carol);
    const id = await c.group(alice, []);
    const put = (who: Who, version: number) =>
      c.call('put', `/api/groups/${id}`, who, { name: 'Jiná', description: null, version });
    expect((await put(carol, 1)).status).toBe(200);
    expect((await put(alice, 1)).body.params).toEqual({ currentVersion: 2, savedByName: 'Carol Správkyně' });
    const owner = await c.call('put', `/api/groups/${id}/owner`, carol, { ownerId: 'dana', version: 2 });
    expect(owner.status, JSON.stringify(owner.body)).toBe(200);
    expect((await put(dana, 2)).body.params).toEqual({ currentVersion: 3, savedByName: 'Carol Správkyně' });
  });

  it('a chapter: a co-author by name, over the content save and over a state change', async () => {
    await c.signIn(alice, dana);
    const a = await c.chapter(alice, 'A', 'draft');
    await c.share(a, alice, 'dana', 'edit');
    const body = {
      name: 'A2',
      description: null,
      content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
      mainModelId: 'm-1',
      subchapterModels: [],
    };
    const put = (who: Who, version: number) => c.call('put', `/api/chapters/${a}`, who, { ...body, version });
    expect((await put(dana, 1)).status).toBe(200);
    expect((await put(alice, 1)).body.params).toEqual({ currentVersion: 2, savedByName: 'Dana Učitelka' });
    expect((await c.call('post', `/api/chapters/${a}/publish`, alice, { version: 2 })).status).toBe(200);
    expect((await put(dana, 2)).body.params).toEqual({ currentVersion: 3, savedByName: 'Alice Nováková' });
    expect((await put(alice, 2)).body.params).toEqual({ currentVersion: 3, savedBySelf: true });
  });
});
