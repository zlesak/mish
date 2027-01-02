import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cellCases, requiredRoles } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { ChapterAccessSources } from '../../../src/modules/chapters';
import { PersonAccessModule } from '../../../src/modules/person-access';
import { QuizzesModule } from '../../../src/modules/quizzes';
import { client, expectShape, matrix, startHarness, type Harness, type Who } from '../courses/courses.fixture';

// What a person can open and why (#1061, AUTH-029, AUD-014): the administrator's list is compared with what that
// student really gets from the lists of chapters and quizzes and by opening each of them.

let h: Harness;
let c: ReturnType<typeof client>;
const log = captureLogger();

const alice: Who = () => c.personas.alice();
const carol: Who = () => c.personas.carol();
const bart: Who = () => c.personas.bart();
const erik: Who = () => c.personas.erik();

const day = (n: number) => new Date(Date.now() + n * 24 * 60 * 60_000).toISOString();

const ids: Record<string, string> = {};
const quizIds: Record<string, string> = {};
let group: string;
let course: string;
let draftCourse: string;

const grantChapter = async (chapterId: string, target: Record<string, unknown>, bounds: object = {}) => {
  const res = await c.call('post', `/api/chapters/${chapterId}/access-grants`, alice, { target, ...bounds });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
};
const quiz = async (name: string, chapterId: string | null, publish = true): Promise<string> => {
  const created = await c.call('post', '/api/quizzes', alice, {
    name,
    description: 'Opakování',
    chapterId,
    timeLimit: 10,
    maxAttempts: null,
    showCorrectAnswers: false,
    questions: [
      {
        type: 'SINGLE_CHOICE',
        questionText: 'Která?',
        points: 1,
        options: [
          { itemId: 'a', text: 'A' },
          { itemId: 'b', text: 'B' },
        ],
        key: { type: 'SINGLE_CHOICE', correctItemId: 'b' },
      },
    ],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.id as string;
  if (publish) expect((await c.call('post', `/api/quizzes/${id}/publish`, alice, { version: 1 })).status).toBe(200);
  return id;
};

const access = (userId: string, who: Who = carol) => c.call('get', `/api/users/people/${userId}/access`, who);

interface Source {
  kind: string;
  groupId: string | null;
  groupName: string | null;
  courseId: string | null;
  courseName: string | null;
  validFrom: string | null;
  validTo: string | null;
}
interface Item {
  id: string;
  name: string;
  status: string;
  sources: Source[];
}
const byName = (items: Item[]) => new Map(items.map((i) => [i.name, i]));
const short = (item: Item | undefined) =>
  item && [item.status, item.sources.map((s) => [s.kind, s.courseName, s.groupName].join('|')).sort()];

beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), log.logger, { testDatabase, createTestIssuer, testConfig }, [
    QuizzesModule,
    PersonAccessModule,
  ]);
  c = client(h);
  await c.signIn(alice, bart, erik, carol);

  group = await c.group(alice, ['bart']);
  for (const name of ['everyone', 'group', 'course', 'draftCourse', 'person', 'ended', 'longAgo', 'upcoming'])
    ids[name] = await c.chapter(alice, name, name === 'everyone' ? 'all' : 'none');
  for (const name of ['nobody', 'erik', 'unpublished']) ids[name] = await c.chapter(alice, name);
  ids['draft'] = await c.chapter(alice, 'draft', 'draft');

  await grantChapter(ids['group']!, { type: 'group', groupId: group });
  await grantChapter(ids['person']!, { type: 'user', userId: 'bart' }, { validTo: day(30) });
  await grantChapter(ids['ended']!, { type: 'user', userId: 'bart' }, { validFrom: day(-10), validTo: day(-1) });
  await grantChapter(ids['longAgo']!, { type: 'user', userId: 'bart' }, { validFrom: day(-400), validTo: day(-200) });
  await grantChapter(ids['upcoming']!, { type: 'group', groupId: group }, { validFrom: day(5) });
  await grantChapter(ids['erik']!, { type: 'user', userId: 'erik' });
  await grantChapter(ids['unpublished']!, { type: 'user', userId: 'bart' });
  await grantChapter(ids['draft']!, { type: 'all-authenticated' });
  const doc = await c.call('get', `/api/chapters/${ids['unpublished']}`, alice);
  expect(
    (await c.call('post', `/api/chapters/${ids['unpublished']}/unpublish`, alice, { version: doc.body.version }))
      .status,
  ).toBe(200);

  course = await c.course(alice, 'Anatomie', [ids['course']!]);
  await c.grant(course, alice, { type: 'group', groupId: group });
  draftCourse = await c.course(alice, 'Rozpracovaný', [ids['draftCourse']!], false);
  await c.grant(draftCourse, alice, { type: 'all-authenticated' });
  await c.deliver();

  // A group synchronised from Moodle grants like any other.
  await h.t.db.collection<{ _id: string }>('courses_groups').updateOne({ _id: group }, { $set: { source: 'moodle' } });

  quizIds['onEveryone'] = await quiz('onEveryone', ids['everyone']!);
  quizIds['onCourse'] = await quiz('onCourse', ids['course']!);
  quizIds['onNobody'] = await quiz('onNobody', ids['nobody']!);
  quizIds['onEnded'] = await quiz('onEnded', ids['ended']!);
  quizIds['free'] = await quiz('free', null);
  quizIds['draftQuiz'] = await quiz('draftQuiz', ids['everyone']!, false);
});
afterAll(async () => {
  await h.app.close();
  await h.t.close();
});

describe('AUTH-029: the list is what the student really gets', () => {
  it('open chapters and quizzes are those of their lists, and each opens; every other one does not', async () => {
    const res = await access('bart');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expectShape('users.yaml#/components/schemas/PersonAccess', res.body);
    for (const [kind, all, detail] of [
      ['chapters', ids, (id: string) => `/api/chapters/${id}`],
      ['quizzes', quizIds, (id: string) => `/api/quizzes/${id}/summary`],
    ] as const) {
      const open = (res.body[kind].elements as Item[]).filter((i) => i.status === 'open').map((i) => i.id);
      const listed = await c.call('get', `/api/${kind}?size=100`, bart);
      expect([...open].sort(), kind).toEqual((listed.body.elements as { id: string }[]).map((e) => e.id).sort());
      expect(res.body[kind].openTotal, kind).toBe(listed.body.total);
      for (const [name, id] of Object.entries(all))
        expect((await c.call('get', detail(id), bart)).status, `${kind} ${name}`).toBe(open.includes(id) ? 200 : 404);
    }
  });

  it('says why, and what ended lately or starts later; nothing of others, drafts or long ago', async () => {
    const res = await access('bart');
    const chapters = byName(res.body.chapters.elements as Item[]);
    expect([...chapters.keys()].sort()).toEqual(
      ['course', 'draftCourse', 'ended', 'everyone', 'group', 'person', 'upcoming'].sort(),
    );
    expect(short(chapters.get('everyone'))).toEqual(['open', ['everyone||']]);
    expect(short(chapters.get('group'))).toEqual(['open', ['group||Skupina']]);
    expect(short(chapters.get('course'))).toEqual(['open', ['group|Anatomie|Skupina']]);
    expect(short(chapters.get('draftCourse'))).toEqual(['open', ['everyone|Rozpracovaný|']]);
    expect(short(chapters.get('person'))).toEqual(['open', ['person||']]);
    expect(short(chapters.get('ended'))).toEqual(['ended', ['person||']]);
    expect(short(chapters.get('upcoming'))).toEqual(['upcoming', ['group||Skupina']]);
    expect(chapters.get('person')!.sources[0]!.validTo).not.toBeNull();
    const quizzes = byName(res.body.quizzes.elements as Item[]);
    expect([...quizzes.keys()].sort()).toEqual(['free', 'onCourse', 'onEnded', 'onEveryone']);
    expect(short(quizzes.get('free'))).toEqual(['open', ['no-chapter||']]);
    expect(short(quizzes.get('onCourse'))).toEqual(['open', ['group|Anatomie|Skupina']]);
    expect(short(quizzes.get('onEnded'))).toEqual(['ended', ['person||']]);
    // Nothing of what the student did.
    expect(JSON.stringify(res.body)).not.toMatch(/score|attempt|progress|result/i);
  });

  it('a student outside the group gets only what is theirs', async () => {
    const chapters = byName((await access('erik')).body.chapters.elements as Item[]);
    expect([...chapters.keys()].sort()).toEqual(['draftCourse', 'erik', 'everyone']);
  });

  it('each list has a limit, with how many there are in all', async () => {
    const list = await h.app
      .get(ChapterAccessSources)
      .list({ sub: 'bart', roles: new Set(['student']) }, 1, new Date(day(-90)));
    expect([list.openTotal, list.otherTotal, list.elements.map((e) => e.status)]).toEqual([5, 2, ['open', 'ended']]);
  });
});

describe('AUTH-029, AUD-014: who may ask and what is recorded', () => {
  const audits = () =>
    log.lines().filter((l) => l['event.dataset'] === 'mish.audit' && l['event.action'] === 'user.read-person-access');

  it('one record per view of another student, none for a teacher, no name in it', async () => {
    const before = audits().length;
    await access('bart');
    expect(audits().slice(before)).toMatchObject([{ 'event.outcome': 'success', 'user.id': 'carol' }]);
    expect(JSON.stringify(audits())).toContain('bart');
    expect(JSON.stringify(audits())).not.toContain('Bart Student');
    const teacher = await access('alice');
    expect(teacher.body).toEqual({
      byRole: true,
      chapters: { openTotal: 0, otherTotal: 0, elements: [] },
      quizzes: { openTotal: 0, otherTotal: 0, elements: [] },
    });
    expect((await access('carol')).body.byRole).toBe(true);
    expect((await access('nobody-at-all')).status).toBe(404);
    expect(audits()).toHaveLength(before + 1);
  });

  it('every matrix cell of getPersonAccess', async () => {
    const who: Record<string, Who> = { admin: carol, teacher: alice, student: erik };
    for (const cell of cellCases(matrix, 'getPersonAccess')) {
      const res = await access('bart', who[cell.role]);
      expect(res.status, cell.role).toBe(cell.role === 'admin' ? 200 : 403);
    }
    expect(requiredRoles(matrix, 'getPersonAccess')).toEqual(['admin']);
    expect((await c.http().get('/api/users/people/bart/access')).status).toBe(401);
  });
});
