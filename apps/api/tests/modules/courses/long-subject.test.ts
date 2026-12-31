import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { client, COLLECTIONS, startHarness, type Harness, type Who } from './courses.fixture';

// #951: a subject (`sub`) of 255 characters, the longest OIDC allows, works wherever a person is named: owners, grants,
// publishing, collaborators, group members and the listing filters. 256 characters is refused.

const TEACHER = 't'.repeat(255);
const STUDENT = 's'.repeat(255);

let h: Harness;
let c: ReturnType<typeof client>;
const log = captureLogger();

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
});

const alice: Who = () => c.personas.alice();
const carol: Who = () => c.personas.carol();
const teacher: Who = () => c.bearer(TEACHER, ['teacher'], { name: 'Tereza Dlouhá', preferred_username: 'tereza' })();
const student: Who = () => c.bearer(STUDENT, ['student'], { name: 'Sam Dlouhý', preferred_username: 'sam' })();

const ok = (res: { status: number; body: unknown }, status = 200) =>
  expect(res.status, JSON.stringify(res.body)).toBe(status);
const chapterBody = (name: string) => ({
  name,
  description: null,
  content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
  mainModelId: 'm-1',
  subchapterModels: [],
});

describe('#951: a subject of 255 characters', () => {
  it('owns, saves and hands over a course and a chapter', async () => {
    await c.signIn(alice, teacher);
    const chapterId = await c.chapter(teacher, 'Dlouhá', 'draft');
    const courseId = await c.course(teacher, 'Kurz', [chapterId], false);
    const course = { name: 'Kurz 2', chapterIds: [chapterId] };
    ok(await c.call('put', `/api/courses/${courseId}`, teacher, { ...course, ownerIds: [TEACHER], version: 1 }));
    ok(
      await c.call('put', `/api/courses/${courseId}`, teacher, { ...course, ownerIds: [TEACHER, 'alice'], version: 2 }),
    );
    ok(await c.call('put', `/api/chapters/${chapterId}`, teacher, { ...chapterBody('Znovu'), version: 1 }));
    ok(await c.call('put', `/api/chapters/${chapterId}/owner`, carol, { ownerId: 'alice', version: 2 }));
    ok(await c.call('put', `/api/chapters/${chapterId}/owner`, carol, { ownerId: TEACHER, version: 3 }));
    for (const url of [`/api/chapters?ownerId=${TEACHER}`, `/api/chapters?creatorId=${TEACHER}`]) {
      const list = await c.call('get', url, teacher);
      ok(list);
      expect(list.body.total).toBe(1);
    }
  });

  it('is given access: course and chapter grants, publishing, collaborators and groups', async () => {
    await c.signIn(alice, teacher, student);
    const chapterId = await c.chapter(alice, 'Alicina', 'draft');
    ok(
      await c.call('post', `/api/chapters/${chapterId}/publish`, alice, {
        version: 1,
        access: { audience: 'selected', targets: [{ type: 'user', userId: STUDENT }] },
      }),
    );
    expect(await c.reads(student, chapterId)).toBe(200);
    ok(
      await c.call('post', `/api/chapters/${chapterId}/access-grants`, alice, {
        target: { type: 'user', userId: TEACHER },
      }),
      201,
    );
    await c.share(chapterId, alice, TEACHER, 'edit');
    await c.unshare(chapterId, alice, TEACHER);

    const second = await c.chapter(alice, 'Druhá');
    const courseId = await c.course(alice, 'Kurz', [second]);
    await c.grant(courseId, alice, { type: 'user', userId: STUDENT });
    await c.deliver();
    expect(await c.reads(student, second)).toBe(200);

    const groupId = await c.group(alice, [STUDENT]);
    await c.grant(courseId, alice, { type: 'group', groupId });
    await c.deliver();
    ok(await c.call('delete', `/api/groups/${groupId}/members/${STUDENT}`, alice), 204);
    // Every event with such a subject was read by its consumer.
    expect(await h.t.db.collection('kit_outbox').countDocuments({ status: { $ne: 'published' } })).toBe(0);
  });

  it('256 characters are refused', async () => {
    await c.signIn(alice);
    const long = 'x'.repeat(256);
    const chapterId = await c.chapter(alice, 'A', 'draft');
    const courseId = await c.course(alice, 'Kurz', [chapterId], false);
    const groupId = await c.group(alice, []);
    const user = { target: { type: 'user', userId: long } };
    const refused = async (method: 'get' | 'post' | 'put' | 'delete', url: string, body?: unknown) => {
      const res = await c.call(method, url, carol, body);
      expect([res.status, res.body.code], `${method} ${url.slice(0, 60)}`).toEqual([400, 'REQUEST_INVALID']);
    };
    await refused('put', `/api/courses/${courseId}`, { name: 'K', chapterIds: [], ownerIds: [long], version: 1 });
    await refused('post', `/api/courses/${courseId}/access-grants`, user);
    await refused('post', `/api/chapters/${chapterId}/access-grants`, user);
    await refused('post', `/api/chapters/${chapterId}/publish`, {
      version: 1,
      access: { audience: 'selected', targets: [{ type: 'user', userId: long }] },
    });
    await refused('put', `/api/chapters/${chapterId}/owner`, { ownerId: long, version: 1 });
    await refused('put', `/api/chapters/${chapterId}/collaborators/${long}`, { right: 'edit' });
    await refused('delete', `/api/chapters/${chapterId}/collaborators/${long}`);
    await refused('post', `/api/groups/${groupId}/members`, { userIds: [long] });
    await refused('delete', `/api/groups/${groupId}/members/${long}`);
    await refused('get', `/api/chapters?ownerId=${long}`);
    await refused('get', `/api/chapters?creatorId=${long}`);
    const signedIn = await c.call('get', '/api/chapters', c.bearer(long, ['teacher']));
    expect([signedIn.status, signedIn.body.code]).toEqual([401, 'UNAUTHENTICATED']);
  });
});
