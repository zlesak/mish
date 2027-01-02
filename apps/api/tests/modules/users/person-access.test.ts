import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cellCases, requiredRoles } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { ChapterAccessSources } from '../../../src/modules/chapters';
import { PersonAccessModule } from '../../../src/modules/person-access';
import { QuizAccessSources, QuizzesModule } from '../../../src/modules/quizzes';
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

const daysFromNow = (iso: string | null) =>
  iso === null ? null : Math.round((Date.parse(iso) - Date.now()) / (24 * 60 * 60_000));

interface Source {
  kind: string;
  groupId: string | null;
  groupName: string | null;
  courseId: string | null;
  courseName: string | null;
  courseDraft: boolean;
  validFrom: string | null;
  validTo: string | null;
}
interface Item {
  id: string;
  name: string;
  status: string;
  againFrom: string | null;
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
  // Grants that follow on, that leave a gap, and ones of another time beside one that holds.
  for (const name of ['followed', 'gap', 'longest', 'mixed', 'midnight', 'dayOff', 'pieces'])
    ids[name] = await c.chapter(alice, name);
  const toBart = { type: 'user', userId: 'bart' };
  await grantChapter(ids['followed']!, toBart, { validTo: day(1) });
  await grantChapter(ids['followed']!, toBart, { validFrom: day(0.5), validTo: day(60) });
  await grantChapter(ids['gap']!, toBart, { validTo: day(1) });
  await grantChapter(ids['gap']!, { type: 'group', groupId: group }, { validFrom: day(10) });
  await grantChapter(ids['gap']!, { type: 'all-authenticated' }, { validFrom: day(-10), validTo: day(-1) });
  await grantChapter(ids['longest']!, toBart, { validTo: day(60) });
  await grantChapter(ids['longest']!, toBart, { validTo: day(1) });
  await grantChapter(ids['mixed']!, toBart, { validFrom: day(-400), validTo: day(-200) });
  await grantChapter(ids['mixed']!, { type: 'group', groupId: group }, { validFrom: day(-10), validTo: day(-1) });
  // As the date pickers make them: to the last millisecond of a day, from the first of the next one.
  const at = (n: number, time: string) => `${day(n).slice(0, 10)}T${time}Z`;
  await grantChapter(ids['midnight']!, toBart, { validTo: at(3, '23:59:59.999') });
  await grantChapter(ids['midnight']!, toBart, { validFrom: at(4, '00:00:00.000'), validTo: at(8, '23:59:59.999') });
  await grantChapter(ids['dayOff']!, toBart, { validTo: at(3, '23:59:59.999') });
  await grantChapter(ids['dayOff']!, toBart, { validFrom: at(5, '00:00:00.000') });
  const toGroup = { type: 'group', groupId: group };
  await grantChapter(ids['pieces']!, toGroup, { validTo: day(2) });
  await grantChapter(ids['pieces']!, toBart, { validFrom: day(1), validTo: day(20) });
  await grantChapter(ids['pieces']!, toGroup, { validFrom: day(10), validTo: day(30) });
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
      [
        'course',
        'draftCourse',
        'ended',
        'everyone',
        'followed',
        'gap',
        'group',
        'longest',
        'mixed',
        'person',
        'upcoming',
        'midnight',
        'dayOff',
        'pieces',
      ].sort(),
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

  it('grants that follow on end at the real end; after a gap the next start is named', async () => {
    const chapters = byName((await access('bart')).body.chapters.elements as Item[]);
    const of = (name: string) => {
      const item = chapters.get(name)!;
      return [
        item.status,
        daysFromNow(item.againFrom),
        item.sources.map((s) => [s.kind, daysFromNow(s.validFrom), daysFromNow(s.validTo)]),
      ];
    };
    // `daysFromNow` rounds half a day up.
    expect(of('followed')).toEqual(['open', null, [['person', null, 60]]]);
    expect(of('longest')).toEqual(['open', null, [['person', null, 60]]]);
    // Neither the ended grant nor the one after the gap is a source of what holds now.
    expect(of('gap')).toEqual(['open', 10, [['person', null, 1]]]);
    // The grant that ended long ago is not shown beside the one that ended lately.
    expect(of('mixed')).toEqual(['ended', null, [['group', -10, -1]]]);
  });

  it('a millisecond between two days is no break, a day is; each source says only what it gives', async () => {
    const chapters = byName((await access('bart')).body.chapters.elements as Item[]);
    const midnight = chapters.get('midnight')!;
    expect(midnight.againFrom).toBeNull();
    expect(midnight.sources.map((s) => s.validTo?.slice(10))).toEqual(['T23:59:59.999Z']);
    expect(daysFromNow(midnight.sources[0]!.validTo)).toBeGreaterThanOrEqual(7);
    const dayOff = chapters.get('dayOff')!;
    expect(dayOff.againFrom?.slice(10)).toBe('T00:00:00.000Z');
    expect(dayOff.sources).toHaveLength(1);
    // The group gives nothing between +2 and +10 days, though the chapter stays open until +30.
    expect(chapters.get('pieces')!.againFrom).toBeNull();
    expect(
      chapters.get('pieces')!.sources.map((s) => [s.kind, daysFromNow(s.validFrom), daysFromNow(s.validTo)]),
    ).toEqual([
      ['group', null, 2],
      ['group', 10, 30],
      ['person', 1, 20],
    ]);
  });

  it('marks a course that is still a draft', async () => {
    const chapters = byName((await access('bart')).body.chapters.elements as Item[]);
    expect(chapters.get('draftCourse')!.sources.map((s) => s.courseDraft)).toEqual([true]);
    expect(chapters.get('course')!.sources.map((s) => s.courseDraft)).toEqual([false]);
  });

  it('names the public sample only when the student does not have that chapter open', async () => {
    const mark = async (id: string) => {
      const doc = await c.call('get', `/api/chapters/${id}`, carol);
      const res = await c.call('put', `/api/chapters/${id}/public-sample`, carol, {
        version: doc.body.version,
        rightsConfirmed: true,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    };
    expect((await access('bart')).body.publicSample).toBeNull();
    await mark(ids['nobody']!);
    expect((await access('bart')).body.publicSample).toBe('nobody');
    await mark(ids['everyone']!);
    expect((await access('bart')).body.publicSample).toBeNull();
  });

  it('a person without any role is not told to have more by a role: nothing is open', async () => {
    await h.t.db
      .collection<{ _id: string }>('users')
      .insertOne({ _id: 'noone', name: 'Bez role', nameKey: 'bez role', roles: [], lastSeen: new Date() } as never);
    const res = await access('noone');
    expect([res.body.byRole, res.body.chapters.openTotal, res.body.quizzes.openTotal]).toEqual([false, 0, 0]);
  });

  it('a student outside the group gets only what is theirs', async () => {
    const chapters = byName((await access('erik')).body.chapters.elements as Item[]);
    expect([...chapters.keys()].sort()).toEqual(['draftCourse', 'erik', 'everyone', 'gap']);
  });

  it('each list has a limit, with how many there are in all', async () => {
    const view = await h.app
      .get(ChapterAccessSources)
      .view({ sub: 'bart', roles: new Set(['student']) }, new Date(day(-90)));
    const list = await view.list(1);
    expect([list.openTotal, list.otherTotal, list.elements.map((e) => e.status)]).toEqual([11, 3, ['open', 'ended']]);
    const quizzes = await h.app.get(QuizAccessSources).list({ sub: 'bart', roles: new Set(['student']) }, view, 1);
    expect([quizzes.openTotal, quizzes.otherTotal, quizzes.elements.map((e) => e.status)]).toEqual([
      3,
      1,
      ['open', 'ended'],
    ]);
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
      publicSample: null,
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
