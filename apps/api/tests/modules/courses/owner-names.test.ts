import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { UsersPublicApi } from '../../../src/modules/users';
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
    expect(student).toMatchObject({ creatorId: null, creatorName: null });
    expect(student).not.toHaveProperty('ownerNames');
    expect(JSON.stringify(student)).not.toMatch(/Dana|Alice/);
    expectShape('course.yaml#/components/schemas/Course', student);
    const listed = await get<{ elements: Record<string, unknown>[] }>('/api/courses', bart);
    expect(listed.elements[0]).toMatchObject({ creatorId: null, creatorName: null });
  });

  it('a handover together with another change moves `updated`', async () => {
    await c.signIn(alice, dana);
    const id = await c.course(alice, 'K', [await c.chapter(alice, 'A', 'all')]);
    const before = await get<{ version: number; updated: string; chapterIds: string[] }>(`/api/courses/${id}`, alice);
    const res = await c.call('put', `/api/courses/${id}`, carol, {
      name: 'Jiný název',
      chapterIds: before.chapterIds,
      ownerIds: ['dana'],
      version: before.version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as { updated: string }).updated > before.updated).toBe(true);
  });
});

describe('the other answers with an owner', () => {
  it('a publish names the owner of the chapter it returns', async () => {
    await c.signIn(alice);
    const id = await c.chapter(alice, 'A', 'draft');
    const res = await c.call('post', `/api/chapters/${id}/publish`, alice, { version: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as { chapter: unknown }).chapter).toMatchObject({ ownerName: 'Alice Nováková' });
  });

  it('a student’s reading progress names the owner only', async () => {
    await c.signIn(alice, dana, bart);
    // A subchapter to have read: the fixture's chapters have no heading.
    const created = await c.call('post', '/api/chapters', alice, {
      name: 'A',
      description: null,
      content: { blocks: [{ id: 'h1', type: 'header', data: { text: 'Část', level: 1 } }] },
      mainModelId: 'm-1',
      subchapterModels: [],
    });
    const id = (created.body as { id: string }).id;
    const publish = { version: 1, access: { audience: 'all-authenticated' } };
    expect((await c.call('post', `/api/chapters/${id}/publish`, alice, publish)).status).toBe(200);
    await handOver(id);
    const put = await c.call('put', `/api/chapters/${id}/reading-progress`, bart, { read: true, subchapterId: 'h1' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const list = await get<{ elements: { chapter: unknown }[] }>(
      `/api/chapters/reading-progress?chapterId=${id}`,
      bart,
    );
    expect(list.elements[0]!.chapter).toMatchObject({ ownerName: 'Dana Učitelka', creatorName: null, creatorId: null });
    expect(JSON.stringify(list)).not.toContain('Alice');
  });

  it('refuses a student the listing by creator, which staff keep', async () => {
    await c.signIn(alice, bart);
    await c.chapter(alice, 'A', 'all');
    for (const list of ['chapters', 'courses'])
      for (const query of ['creatorId=alice', 'creatorName=Alice', 'sortBy=creatorName', 'sortBy=creatorId']) {
        if (list === 'courses' && !query.startsWith('sortBy')) continue;
        const refused = await c.call('get', `/api/${list}?${query}`, bart);
        expect([list, query, refused.status]).toEqual([list, query, 403]);
        expect(refused.body).toMatchObject({ code: 'ROLE_REQUIRED', params: { roles: ['teacher', 'admin'] } });
        await get(`/api/${list}?${query}`, alice);
      }
  });

  it('a failed read of the names leaves them out, not the answer', async () => {
    await c.signIn(alice, dana);
    const id = await c.chapter(alice, 'A');
    const spy = vi.spyOn(h.app.get(UsersPublicApi), 'displayNames').mockRejectedValue(new Error('down'));
    const detail = await get(`/api/chapters/${id}`, dana);
    spy.mockRestore();
    expect(detail).toMatchObject({ ownerId: 'alice', creatorName: 'Alice Nováková' });
    expect(detail).not.toHaveProperty('ownerName');
  });

  it('a failed read of the names still gives a student no creator', async () => {
    await c.signIn(alice, bart);
    const id = await c.chapter(alice, 'A', 'all');
    const spy = vi.spyOn(h.app.get(UsersPublicApi), 'displayNames').mockRejectedValue(new Error('down'));
    const detail = await get(`/api/chapters/${id}`, bart);
    spy.mockRestore();
    expect(detail).toMatchObject({ ownerId: 'alice', creatorId: null, creatorName: null });
    expect(detail).not.toHaveProperty('ownerName');
  });
});
