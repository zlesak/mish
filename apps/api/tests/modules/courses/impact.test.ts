import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { client, COLLECTIONS, expectShape, startHarness, type Harness, type Who } from './courses.fixture';

// What a teacher's change takes from students, asked before it (CRS-048, CRS-049; issue #1062): deleting a course,
// removing a chapter from it, removing a collaborator of a chapter, and the chapter's other accesses on the course.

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
const fay: Who = () => c.bearer('fay', ['student'], { name: 'Fay Studentka' })();

const impact = async (course: string, who: Who, chapterId?: string) => {
  const query = chapterId === undefined ? '' : `?chapterId=${chapterId}`;
  const res = await c.call('get', `/api/courses/${course}/impact${query}`, who);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expectShape('course.yaml#/components/schemas/CourseImpact', res.body);
  return res.body as {
    students: number;
    everyone: boolean;
    from: string | null;
    chapters: { chapterId: string; students: number; everyone: boolean }[];
  };
};
const collaboratorImpact = async (chapter: string, userId: string, who: Who) => {
  const res = await c.call('get', `/api/chapters/${chapter}/collaborators/${userId}/impact`, who);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expectShape('chapter.yaml#/components/schemas/CollaboratorImpact', res.body);
  return res.body;
};
const grantChapter = async (
  chapter: string,
  who: Who,
  target: Record<string, unknown>,
  interval: Record<string, string> = {},
) => {
  const res = await c.call('post', `/api/chapters/${chapter}/access-grants`, who, { target, ...interval });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
};

describe('CRS-048: what deleting a course or removing a chapter takes from students', () => {
  it('a student counts once; one who keeps a chapter by its own access or another course does not lose it', async () => {
    await c.signIn(bart, erik, fay);
    const a = await c.chapter(alice, 'A');
    const b = await c.chapter(alice, 'B');
    const draft = await c.chapter(alice, 'Koncept', 'draft');
    const course = await c.course(alice, 'K', [a, b, draft]);
    const g = await c.group(alice, ['bart', 'erik']);
    await c.grant(course, alice, { type: 'group', groupId: g });
    await c.grant(course, alice, { type: 'user', userId: 'bart' });
    await c.grant(course, alice, { type: 'user', userId: 'fay' });
    // erik keeps A by its own access, fay keeps B by another course.
    await grantChapter(a, alice, { type: 'user', userId: 'erik' });
    const other = await c.course(alice, 'Jiný', [b]);
    await c.grant(other, alice, { type: 'user', userId: 'fay' });
    await c.deliver();

    const all = await impact(course, alice);
    expect(all).toEqual({
      students: 3,
      everyone: false,
      from: null,
      chapters: [
        { chapterId: a, students: 2, everyone: false },
        { chapterId: b, students: 2, everyone: false },
      ],
    });
    expect(await impact(course, alice, b)).toEqual({
      students: 2,
      everyone: false,
      from: null,
      chapters: [{ chapterId: b, students: 2, everyone: false }],
    });
    // A draft is read by no student.
    expect(await impact(course, carol, draft)).toEqual({ students: 0, everyone: false, from: null, chapters: [] });
  });

  it('"all signed-in": from the course the number is unknown; on the chapter itself nobody loses it', async () => {
    await c.signIn(bart);
    const a = await c.chapter(alice, 'A');
    const b = await c.chapter(alice, 'B', 'all');
    const course = await c.course(alice, 'K', [a, b]);
    await c.grant(course, alice, { type: 'all-authenticated' });
    await c.grant(course, alice, { type: 'user', userId: 'bart' });
    await c.deliver();
    expect(await impact(course, alice)).toEqual({
      students: 0,
      everyone: true,
      from: null,
      chapters: [{ chapterId: a, students: 0, everyone: true }],
    });
  });

  it('only who may change the course: another teacher and a student 403, an unknown course or chapter 404', async () => {
    await c.signIn(bart);
    const a = await c.chapter(alice, 'A');
    const course = await c.course(alice, 'K', [a]);
    expect((await c.call('get', `/api/courses/${course}/impact`, dana)).status).toBe(403);
    expect((await c.call('get', `/api/courses/${course}/impact`, bart)).status).toBe(403);
    expect((await c.call('get', `/api/courses/nic/impact`, alice)).status).toBe(404);
    expect((await c.call('get', `/api/courses/${course}/impact?chapterId=nic`, alice)).status).toBe(404);
    expect((await c.call('get', `/api/courses/${course}/impact?chapterId=a.b`, alice)).status).toBe(400);
  });
});

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();
const courseGrantFor = async (courseId: string, who: Who, userId: string, interval: Record<string, string>) => {
  const target = { type: 'user', userId };
  const res = await c.call('post', `/api/courses/${courseId}/access-grants`, who, { target, ...interval });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
};

describe('CRS-048: when the lost and the kept access hold', () => {
  const setup = async (courseTime: Record<string, string>, own?: Record<string, string>) => {
    await c.signIn(bart);
    const a = await c.chapter(alice, 'A');
    const course = await c.course(alice, 'K', [a]);
    await courseGrantFor(course, alice, 'bart', courseTime);
    if (own) await grantChapter(a, alice, { type: 'user', userId: 'bart' }, own);
    await c.deliver();
    return impact(course, alice);
  };

  it('an access that stays but ends sooner than the lost one keeps nothing', async () => {
    expect((await setup({ validTo: day(90) }, { validTo: day(1) })).students).toBe(1);
  });

  it('an access without an end is not covered by one that ends', async () => {
    expect((await setup({}, { validTo: day(90) })).students).toBe(1);
  });

  it('an access that stays but starts later than the lost one keeps nothing', async () => {
    expect((await setup({}, { validFrom: day(7) })).students).toBe(1);
  });

  it('an access covering the whole rest of the lost one keeps it', async () => {
    expect((await setup({ validFrom: day(-9), validTo: day(30) }, { validTo: day(30) })).students).toBe(0);
  });

  it('a lost access still to come is counted, with the day it starts', async () => {
    const from = day(3);
    expect(await setup({ validFrom: from })).toMatchObject({ students: 1, from });
  });

  it('a lost access still to come that is covered takes nothing and has no day', async () => {
    expect(await setup({ validFrom: day(3) }, {})).toMatchObject({ students: 0, from: null });
  });

  it('a lost access that is over takes nothing', async () => {
    expect((await setup({ validFrom: day(-9), validTo: day(-1) })).students).toBe(0);
  });

  it('a student in two groups of the course counts once', async () => {
    await c.signIn(bart);
    const a = await c.chapter(alice, 'A');
    const course = await c.course(alice, 'K', [a]);
    for (const groupId of [await c.group(alice, ['bart']), await c.group(alice, ['bart'])])
      await c.grant(course, alice, { type: 'group', groupId });
    await c.deliver();
    expect(await impact(course, alice)).toMatchObject({ students: 1, chapters: [{ students: 1 }] });
  });
});

describe('CRS-049: what removing a collaborator of a chapter takes from courses and their students', () => {
  it('names each course whose access stops reaching the chapter and counts the students who lose it', async () => {
    await c.signIn(bart, erik, fay, dana);
    const a = await c.chapter(alice, 'A');
    await c.share(a, alice, 'dana');
    const danas = await c.course(dana, 'Danin kurz', [a]);
    const g = await c.group(dana, ['bart', 'erik']);
    await c.grant(danas, dana, { type: 'group', groupId: g });
    await c.grant(danas, dana, { type: 'user', userId: 'fay' });
    // The owner's own course keeps fay on the chapter.
    const alices = await c.course(alice, 'Alicin kurz', [a]);
    await c.grant(alices, alice, { type: 'user', userId: 'fay' });
    await c.deliver();

    expect(await collaboratorImpact(a, 'dana', alice)).toEqual({
      students: 2,
      everyone: false,
      from: null,
      courses: [{ courseId: danas, name: 'Danin kurz', students: 2, everyone: false }],
    });
    // Nobody to take away: not a collaborator.
    expect(await collaboratorImpact(a, 'fay', carol)).toEqual({
      students: 0,
      everyone: false,
      from: null,
      courses: [],
    });
    // The answer is what the removal then does.
    await c.unshare(a, alice, 'dana');
    expect([await c.reads(bart, a), await c.reads(erik, a), await c.reads(fay, a)]).toEqual([404, 404, 200]);
  });

  it('a draft chapter: the course is named, no student loses it', async () => {
    await c.signIn(bart, dana);
    const a = await c.chapter(alice, 'Koncept', 'draft');
    await c.share(a, alice, 'dana');
    const danas = await c.course(dana, 'Danin kurz', [a]);
    await c.grant(danas, dana, { type: 'user', userId: 'bart' });
    await c.deliver();
    expect(await collaboratorImpact(a, 'dana', alice)).toMatchObject({
      students: 0,
      courses: [{ courseId: danas, students: 0 }],
    });
  });

  it('a course whose other access keeps giving the same people the chapter is not named', async () => {
    await c.signIn(bart, dana);
    const a = await c.chapter(alice, 'A');
    await c.share(a, alice, 'dana');
    const danas = await c.course(dana, 'Danin kurz', [a]);
    await c.grant(danas, dana, { type: 'user', userId: 'bart' });
    await c.grant(danas, carol, { type: 'user', userId: 'bart' });
    await c.deliver();
    expect(await collaboratorImpact(a, 'dana', alice)).toMatchObject({ students: 0, courses: [] });
  });

  it('only the owner and the admin: the collaborator and a student 403', async () => {
    await c.signIn(bart, dana);
    const a = await c.chapter(alice, 'A');
    await c.share(a, alice, 'dana', 'edit');
    const url = `/api/chapters/${a}/collaborators/dana/impact`;
    expect((await c.call('get', url, dana)).status).toBe(403);
    expect((await c.call('get', url, bart)).status).toBe(403);
    expect((await c.call('get', `/api/chapters/nic/collaborators/dana/impact`, alice)).status).toBe(404);
  });
});

describe('CRS-045: the course says which chapter students reach another way than through it', () => {
  it('own access or another course = otherAccess; told only to the course owners and the admin', async () => {
    await c.signIn(bart, dana);
    const a = await c.chapter(alice, 'A');
    const b = await c.chapter(alice, 'B', 'all');
    const d = await c.chapter(alice, 'D');
    const course = await c.course(alice, 'K', [a, b, d]);
    await c.grant(course, alice, { type: 'user', userId: 'bart' });
    const other = await c.course(alice, 'Jiný', [d]);
    await c.grant(other, alice, { type: 'user', userId: 'bart' });
    await c.deliver();
    const flags = async (who: Who) => {
      const res = await c.call('get', `/api/courses/${course}`, who);
      expectShape('course.yaml#/components/schemas/Course', res.body);
      return res.body.chapters.map((x: { otherAccess?: boolean }) => x.otherAccess);
    };
    expect(await flags(alice)).toEqual([false, true, true]);
    expect(await flags(carol)).toEqual([false, true, true]);
    expect(await flags(dana)).toEqual([undefined, undefined, undefined]);
  });
});
