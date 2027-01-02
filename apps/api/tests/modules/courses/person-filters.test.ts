import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { client, COLLECTIONS, startHarness, type Harness, type Who } from './courses.fixture';

// What one person owns and is a member of, for the admin's page of a person (#1061, AUTH-028): the owner and member
// filters of listCourses and listGroups. They only narrow what the caller may list anyway.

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

const ids = async (url: string, who: Who): Promise<string[]> => {
  const res = await c.call('get', url, who);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.total).toBe(res.body.elements.length);
  return (res.body.elements as { id: string }[]).map((e) => e.id).sort();
};

describe('AUTH-028: the courses and groups of one person', () => {
  it('listCourses?ownerId= and listGroups?ownerId=/memberId= give exactly that person’s', async () => {
    await c.signIn(alice, dana, carol, bart);
    const chapterOfAlice = await c.chapter(alice, 'Lebka');
    const chapterOfDana = await c.chapter(dana, 'Páteř');
    const courseOfAlice = await c.course(alice, 'Anatomie', [chapterOfAlice]);
    const courseOfDana = await c.course(dana, 'Histologie', [chapterOfDana], false);
    const groupOfAlice = await c.group(alice, ['bart']);
    const groupOfDana = await c.group(dana, []);

    expect(await ids('/api/courses?ownerId=alice', carol)).toEqual([courseOfAlice]);
    expect(await ids('/api/courses?ownerId=alice&ownerId=dana', carol)).toEqual([courseOfAlice, courseOfDana].sort());
    expect(await ids('/api/groups?ownerId=dana', carol)).toEqual([groupOfDana]);
    expect(await ids('/api/groups?memberId=bart', carol)).toEqual([groupOfAlice]);
    expect(await ids('/api/groups?memberId=nobody', carol)).toEqual([]);
  });

  it('narrows only: a teacher never gets another teacher’s group, a student no group list at all', async () => {
    await c.signIn(alice, dana, bart);
    await c.group(alice, ['bart']);
    expect(await ids('/api/groups?ownerId=alice', dana)).toEqual([]);
    expect(await ids('/api/groups?memberId=bart', dana)).toEqual([]);
    expect((await c.call('get', '/api/groups?memberId=bart', bart)).status).toBe(403);
    const chapter = await c.chapter(dana, 'Koncept', 'draft');
    await c.course(dana, 'Koncept kurzu', [chapter], false);
    expect(await ids('/api/courses?ownerId=dana', bart)).toEqual([]);
  });
});
