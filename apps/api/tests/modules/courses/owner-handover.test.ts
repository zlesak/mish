import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { client, COLLECTIONS, startHarness, type Harness, type Who } from './courses.fixture';

// The order in which the administrator hands over what a leaving teacher has (guide `owner-change`, "Když učitel
// odchází", CRS-043): students keep their chapters after every step. alice leaves, dana takes over, carol is the admin.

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
const erik: Who = () => c.personas.erik();

/** alice's chapter in her course, which bart reads through her group and erik through a grant of his own. */
async function setup() {
  await c.signIn(alice, dana, bart, erik);
  const chapter = await c.chapter(alice, 'A');
  const course = await c.course(alice, 'K', [chapter]);
  const group = await c.group(alice, ['bart']);
  const toGroup = await c.grant(course, alice, { type: 'group', groupId: group });
  const toStudent = await c.grant(course, alice, { type: 'user', userId: 'erik' });
  await c.deliver();
  return { chapter, course, group, toGroup, toStudent };
}

const stored = async (collection: string, id: string) =>
  (await h.t.db.collection<{ _id: string; version: number; name: string }>(collection).findOne({ _id: id }))!;

async function handOver(kind: 'chapters' | 'groups', id: string, extra: Record<string, unknown> = {}) {
  const { version } = await stored(kind === 'chapters' ? 'chapters' : 'courses_groups', id);
  const res = await c.call('put', `/api/${kind}/${id}/owner`, carol, { ownerId: 'dana', version, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await c.deliver();
}

async function setCourseOwners(id: string, chapterIds: string[], ownerIds: string[]) {
  const { name, version } = await stored('courses_courses', id);
  const res = await c.call('put', `/api/courses/${id}`, carol, { name, chapterIds, ownerIds, version });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  await c.deliver();
}

async function revoke(course: string, grant: string, who: Who = carol) {
  expect((await c.call('delete', `/api/courses/${course}/access-grants/${grant}`, who)).status).toBe(204);
  await c.deliver();
}

const studentsRead = async (chapter: string, step: string) => {
  expect([await c.reads(bart, chapter), await c.reads(erik, chapter)], step).toEqual([200, 200]);
};

describe('the order of a handover when a teacher leaves', () => {
  it('admin grants first, then chapters, course owners, old grants and groups: nobody loses the chapter', async () => {
    const { chapter, course, group, toGroup, toStudent } = await setup();
    const again = await c.grant(course, carol, { type: 'group', groupId: group });
    await c.grant(course, carol, { type: 'user', userId: 'erik' });
    await c.deliver();
    await studentsRead(chapter, 'grants added again');
    await handOver('chapters', chapter);
    await studentsRead(chapter, 'chapter handed over');
    await setCourseOwners(course, [chapter], ['dana']);
    await studentsRead(chapter, 'course owners set');
    await revoke(course, toGroup);
    await revoke(course, toStudent);
    await studentsRead(chapter, 'old grants removed');
    await handOver('groups', group);
    await studentsRead(chapter, 'group handed over');

    // The new owner may replace the administrator's grant by her own, in this order.
    await c.grant(course, dana, { type: 'group', groupId: group });
    await c.deliver();
    await revoke(course, again, dana);
    await studentsRead(chapter, 'replaced by the new owner');
  });

  it('a student named alone, not added again: kept by the chapter’s previous owner staying a co-author', async () => {
    const { chapter, course, group, toGroup } = await setup();
    await c.grant(course, carol, { type: 'group', groupId: group });
    await c.deliver();
    await handOver('chapters', chapter, { keepPreviousOwnerAs: 'edit' });
    await setCourseOwners(course, [chapter], ['dana']);
    await revoke(course, toGroup);
    await studentsRead(chapter, 'the grant to erik stays');
  });

  it('why the grants come first: a chapter handed over at once ends what the teacher’s grants reached', async () => {
    const { chapter } = await setup();
    await handOver('chapters', chapter);
    expect([await c.reads(bart, chapter), await c.reads(erik, chapter)]).toEqual([404, 404]);
  });

  it('a grant of the administrator also reaches a chapter of the course the teacher could not share', async () => {
    const { course, chapter, group } = await setup();
    const foreign = await c.chapter(dana, 'B');
    await setCourseOwners(course, [chapter, foreign], ['alice']);
    expect(await c.reads(bart, foreign)).toBe(404);
    await c.grant(course, carol, { type: 'group', groupId: group });
    await c.deliver();
    expect(await c.reads(bart, foreign)).toBe(200);
  });
});
