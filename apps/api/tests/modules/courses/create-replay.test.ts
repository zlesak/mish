import 'reflect-metadata';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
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
