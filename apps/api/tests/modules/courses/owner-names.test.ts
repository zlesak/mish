import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { client, COLLECTIONS, expectShape, startHarness, type Harness, type Who } from './courses.fixture';

// Owner and creator of chapters and courses (#1003): who owns is named, a student gets one name only, and a handover
// alone does not move `updated`.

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

const NAMED = { ownerName: 'Dana Učitelka', creatorName: 'Alice Nováková', ownerId: 'dana' };

async function get<T = Record<string, unknown>>(url: string, who: Who): Promise<T> {
  const res = await c.call('get', url, who);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as T;
}

const handOver = async (id: string) => {
  const before = await get<{ version: number; updated: string }>(`/api/chapters/${id}`, alice);
  const res = await c.call('put', `/api/chapters/${id}/owner`, carol, { ownerId: 'dana', version: before.version });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { before, after: res.body as Record<string, unknown> };
};

describe('chapters: the owner’s name', () => {
  it('names the current owner to staff beside the creator, in the write’s answer, the detail and the list', async () => {
    await c.signIn(alice, dana, bart);
    const id = await c.chapter(alice, 'A', 'all');
    const { before, after } = await handOver(id);

    expect(after).toMatchObject({ ...NAMED, updated: before.updated, version: before.version + 1 });
    const detail = await get(`/api/chapters/${id}`, dana);
    expect(detail).toMatchObject({ ...NAMED, updated: before.updated });
    expectShape('chapter.yaml#/components/schemas/Chapter', detail);
    expect((await get<{ elements: unknown[] }>('/api/chapters', alice)).elements[0]).toMatchObject(NAMED);
  });

  it('gives a student the owner’s name only, without the creator’s', async () => {
    await c.signIn(alice, dana, bart);
    const id = await c.chapter(alice, 'A', 'all');
    await handOver(id);

    const one = { ownerName: 'Dana Učitelka', creatorName: null, ownerId: 'dana' };
    for (const url of [`/api/chapters/${id}`, `/api/chapters/${id}/summary`])
      expect(await get(url, bart)).toMatchObject(one);
    const list = await get<{ elements: Record<string, unknown>[] }>('/api/chapters', bart);
    expect(list.elements[0]).toMatchObject(one);
    expect(JSON.stringify(list)).not.toContain('Alice');
  });

  it('names nobody for an owner the directory does not know', async () => {
    await c.signIn(alice, dana);
    const id = await c.chapter(alice, 'A');
    // The directory memoizes whom it wrote: an owner it never saw, rather than a deleted user.
    await h.t.db.collection<{ _id: string }>('chapters').updateOne({ _id: id }, { $set: { ownerId: 'gone' } });
    expect(await get(`/api/chapters/${id}`, dana)).toMatchObject({ ownerId: 'gone', ownerName: null });
  });

  it('filters by the current owner, one or several', async () => {
    await c.signIn(alice, dana);
    const handed = await c.chapter(alice, 'A');
    const kept = await c.chapter(alice, 'B');
    await handOver(handed);

    const names = async (query: string) =>
      (await get<{ elements: { id: string }[] }>(`/api/chapters?${query}`, alice)).elements.map((e) => e.id);
    expect(await names('ownerId=alice')).toEqual([kept]);
    expect(await names('ownerId=dana')).toEqual([handed]);
    expect(await names('ownerId=alice&ownerId=dana')).toEqual([handed, kept]);
  });
});

describe('courses: the owners’ names', () => {
  it('names the owners to staff and nothing new to a student; a handover keeps `updated`', async () => {
    await c.signIn(alice, dana, bart);
    const chapter = await c.chapter(alice, 'A', 'all');
    const id = await c.course(alice, 'K', [chapter]);
    const before = await get<{ version: number; updated: string }>(`/api/courses/${id}`, alice);
    const res = await c.call('put', `/api/courses/${id}`, carol, {
      name: 'K',
      chapterIds: [chapter],
      ownerIds: ['dana'],
      version: before.version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ ownerNames: ['Dana Učitelka'], updated: before.updated });

    const list = await get<{ elements: Record<string, unknown>[] }>('/api/courses', dana);
    expect(list.elements[0]).toMatchObject({ ownerNames: ['Dana Učitelka'], creatorName: 'Alice Nováková' });
    const student = await get(`/api/courses/${id}`, bart);
    expect(student).not.toHaveProperty('ownerNames');
    expect(JSON.stringify(student)).not.toContain('Dana');
  });
});
