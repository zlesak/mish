import 'reflect-metadata';
import type { MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { KIT_MONGO } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { repeatAfterLostCommit } from '../../lost-commit';
import { client, COLLECTIONS, startHarness, type Harness } from './courses.fixture';

// The `Idempotency-Key` of createCourse and createGroup (#524): a repeat of a create answers with the first result, and
// a refused attempt stores nothing, so the same key works once the cause is gone.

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

const post = async (url: string, key: string, body: object) =>
  request(h.app.getHttpServer())
    .post(url)
    .set(await c.personas.alice())
    .set('Idempotency-Key', key)
    .send(body);
const count = (collection: string) => h.t.db.collection(collection).countDocuments();

describe.each([
  ['createCourse', '/api/courses', 'courses_courses', { name: 'Kurz', chapterIds: [] }],
  ['createGroup', '/api/groups', 'courses_groups', { name: 'Skupina' }],
])('%s with Idempotency-Key', (_operation, url, collection, body) => {
  it('a repeat returns the first result; another key creates a second one', async () => {
    const first = await post(url, 'create-key-1', body);
    const again = await post(url, 'create-key-1', body);
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.body).toEqual(first.body);
    expect(await count(collection)).toBe(1);
    expect((await post(url, 'create-key-2', body)).body.id).not.toBe(first.body.id);
    expect(await count(collection)).toBe(2);
  });
});

// #737: the repeat names what was made, and it is there once.
describe('a lost commit of a create (#737)', () => {
  const once = (collection: string, committed: () => Promise<boolean>, url: string, body: object) =>
    repeatAfterLostCommit(h.app.get<MongoClient>(KIT_MONGO), committed, () => post(url, `lost-${collection}`, body));
  const stored = (collection: string) => h.t.db.collection<{ _id: string }>(collection).find().toArray();

  it.each([
    ['createCourse', '/api/courses', 'courses_courses', { name: 'Kurz', chapterIds: [] }],
    ['createGroup', '/api/groups', 'courses_groups', { name: 'Skupina' }],
  ])('%s', async (_operation, url, collection, body) => {
    const id = await once(collection, async () => (await count(collection)) > 0, url, body);
    expect((await stored(collection)).map((d) => String(d._id))).toEqual([id]);
  });

  const grant = { target: { type: 'all-authenticated' } };
  const grantsOf = async (collection: string) =>
    (await h.t.db.collection(collection).findOne({}))?.['accessGrants'] as { id: string }[] | undefined;

  it('createCourseGrant', async () => {
    const course = await post('/api/courses', 'grant-course', { name: 'Kurz', chapterIds: [] });
    const url = `/api/courses/${course.body.id}/access-grants`;
    const made = async () => ((await grantsOf('courses_courses'))?.length ?? 0) > 0;
    const id = await once('course-grant', made, url, grant);
    expect((await grantsOf('courses_courses'))!.map((g) => g.id)).toEqual([id]);
  });

  it('createChapterAccessGrant', async () => {
    const chapterId = await c.chapter(c.personas.alice, 'Lebka');
    await h.t.db.collection('chapters').updateMany({}, { $set: { accessGrants: [] } });
    const made = async () => ((await grantsOf('chapters'))?.length ?? 0) > 0;
    const id = await once('chapter-grant', made, `/api/chapters/${chapterId}/access-grants`, grant);
    expect((await grantsOf('chapters'))!.map((g) => g.id)).toEqual([id]);
  });
});

describe('a refused create', () => {
  it('is not stored: the same key and body succeed once the cause is gone', async () => {
    const chapterId = await c.chapter(c.personas.dana, 'Danina');
    const body = { name: 'Kurz', chapterIds: [chapterId] };
    const refused = await post('/api/courses', 'refused-key', body);
    expect(refused.status).toBe(422);
    const shared = await c.call('put', `/api/chapters/${chapterId}/collaborators/alice`, c.personas.dana, {
      right: 'share',
    });
    expect(shared.status, JSON.stringify(shared.body)).toBe(200);
    const retried = await post('/api/courses', 'refused-key', body);
    expect(retried.status, JSON.stringify(retried.body)).toBe(201);
    expect(retried.headers['idempotent-replay']).toBeUndefined();
  });
});
