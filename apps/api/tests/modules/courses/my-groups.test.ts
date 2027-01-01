import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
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
});
