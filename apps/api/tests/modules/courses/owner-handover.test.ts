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
  it('chapters with the right kept, course owners, group: nothing is added or removed and nobody loses', async () => {
    const { chapter, course, group } = await setup();
    await handOver('chapters', chapter, { keepPreviousOwnerAs: 'edit' });
    await studentsRead(chapter, 'chapter handed over');
    await setCourseOwners(course, [chapter], ['dana']);
    await studentsRead(chapter, 'course owners set');
    await handOver('groups', group);
    await studentsRead(chapter, 'group handed over');

    // What it costs: the leaving teacher's grants do not reach a chapter added later that she cannot share.
    const later = await c.chapter(dana, 'L');
    await setCourseOwners(course, [chapter, later], ['dana']);
    expect([await c.reads(bart, later), await c.reads(erik, later)]).toEqual([404, 404]);
  });

  it('finished for good: the new owner’s grants first, only then the right is taken away', async () => {
    const { chapter, course, group, toGroup, toStudent } = await setup();
    await handOver('chapters', chapter, { keepPreviousOwnerAs: 'edit' });
    await setCourseOwners(course, [chapter], ['dana']);
    await handOver('groups', group);
    await c.grant(course, dana, { type: 'group', groupId: group });
    await c.grant(course, dana, { type: 'user', userId: 'erik' });
    await c.deliver();
    await studentsRead(chapter, 'new grants');
    await c.unshare(chapter, carol, 'alice');
    await c.deliver();
    await studentsRead(chapter, 'right taken away');
    await revoke(course, toGroup);
    await revoke(course, toStudent);
    await studentsRead(chapter, 'old grants removed');
  });

  it('why the right is kept: without it the teacher’s grants end at once, also later', async () => {
    const { chapter } = await setup();
    await handOver('chapters', chapter, { keepPreviousOwnerAs: 'edit' });
    await studentsRead(chapter, 'kept');
    await c.unshare(chapter, carol, 'alice');
    await c.deliver();
    expect([await c.reads(bart, chapter), await c.reads(erik, chapter)]).toEqual([404, 404]);
  });
});
