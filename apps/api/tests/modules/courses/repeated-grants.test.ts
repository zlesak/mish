import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { audited } from '../../shared/write-races';
import { client, COLLECTIONS, startHarness, type Harness, type Who } from './courses.fixture';

// CRS-042: the same access given again is stored once, for a chapter, a course and the readers chosen when publishing.

let h: Harness;
let c: ReturnType<typeof client>;
const log = captureLogger();
let mark = 0;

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
  await c.signIn(alice, dana, carol, bart);
  mark = log.raw().length;
});

const alice: Who = () => c.personas.alice();
const dana: Who = () => c.personas.dana();
const carol: Who = () => c.personas.carol();
const bart: Who = () => c.personas.bart();

interface Entry {
  id: string;
  target: { type: string; userId?: string; groupId?: string };
  validFrom: string | null;
  validTo: string | null;
  origin?: { type: string };
}
interface Stored {
  _id: string;
  version: number;
  revision?: number;
  accessGrants: { id: string }[];
}
const stored = (name: 'chapters' | 'courses_courses', id: string) =>
  h.t.db.collection<Stored>(name).findOne({ _id: id });
const outbox = () => h.t.db.collection('kit_outbox').countDocuments({});
const audit = () => audited(log.raw().slice(mark));

const FROM = '2030-01-01T00:00:00.000Z';
const TO = '2030-06-30T22:00:00.000Z';
const INTERVALS: [string, object, object][] = [
  ['no interval', {}, { validFrom: null, validTo: null }],
  ['both ends', { validFrom: FROM, validTo: TO }, { validFrom: FROM, validTo: TO }],
  ['from only', { validFrom: FROM }, { validFrom: FROM, validTo: null }],
  ['to only', { validTo: TO }, { validFrom: null, validTo: TO }],
  [
    'the same instants in another zone',
    { validFrom: FROM, validTo: TO },
    { validFrom: '2030-01-01T01:00:00+01:00', validTo: '2030-07-01T00:00:00+02:00' },
  ],
];
const TARGETS = ['person', 'group', 'everyone'] as const;
type Kind = (typeof TARGETS)[number];
const targetOf = async (kind: Kind) =>
  kind === 'person'
    ? { type: 'user', userId: 'bart' }
    : kind === 'group'
      ? { type: 'group', groupId: await c.group(alice, ['bart']) }
      : { type: 'all-authenticated' };

const RESOURCES = {
  chapter: {
    collection: 'chapters',
    create: () => c.chapter(alice, 'A'),
    url: (id: string) => `/api/chapters/${id}/access-grants`,
    success: 'create:success',
  },
  course: {
    collection: 'courses_courses',
    create: async () => c.course(alice, 'K', [await c.chapter(alice, 'A')]),
    url: (id: string) => `/api/courses/${id}/access-grants`,
    success: 'course.grant:success',
  },
} as const;

describe.each(['chapter', 'course'] as const)('the same access to a %s again', (name) => {
  const r = RESOURCES[name];
  const give = (id: string, body: object, who = alice) => c.call('post', r.url(id), who, body);
  const state = async (id: string) => {
    const doc = (await stored(r.collection, id))!;
    return { version: doc.version, revision: doc.revision, events: await outbox() };
  };

  describe.each(TARGETS)('for %s', (kind) => {
    it.each(INTERVALS)('one after another, %s: one entry, the stored one is answered', async (_, first, again) => {
      const id = await r.create();
      const target = await targetOf(kind);
      const made = await give(id, { target, ...first });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const before = await state(id);
      mark = log.raw().length;
      const repeated = await give(id, { target, ...again });
      expect([repeated.status, repeated.body, repeated.headers['location']]).toEqual([
        201,
        made.body,
        made.headers['location'],
      ]);
      expect((await stored(r.collection, id))!.accessGrants).toHaveLength(1);
      expect(await state(id)).toEqual(before);
      expect(audit()).toEqual([]);
    });

    it.each(INTERVALS)('six at once, %s: one entry, one write', async (_, first, again) => {
      const id = await r.create();
      const target = await targetOf(kind);
      const before = await state(id);
      mark = log.raw().length;
      const answers = await Promise.all(
        [first, again, first, again, first, again].map((interval) => give(id, { target, ...interval })),
      );
      const entries = (await stored(r.collection, id))!.accessGrants;
      expect(entries).toHaveLength(1);
      expect(answers.map((a) => [a.status, a.body.id])).toEqual(Array(6).fill([201, entries[0]!.id]));
      expect((await state(id)).version).toBe(before.version);
      if (name === 'course') expect((await state(id)).events).toBe(before.events + 1);
      expect(audit()).toEqual([r.success]);
    });
  });

  it('another interval stays a second entry', async () => {
    const id = await r.create();
    const target = await targetOf('group');
    const bodies = [
      {},
      { validFrom: FROM },
      { validTo: TO },
      { validFrom: FROM, validTo: TO },
      { validFrom: FROM, validTo: '2030-06-30T22:00:00.001Z' },
    ];
    for (const interval of bodies) expect((await give(id, { target, ...interval })).status).toBe(201);
    expect((await stored(r.collection, id))!.accessGrants).toHaveLength(bodies.length);
  });

  it('another person or group stays a second entry', async () => {
    const id = await r.create();
    const targets = [
      await targetOf('person'),
      { type: 'user', userId: 'erik' },
      await targetOf('group'),
      await targetOf('group'),
      await targetOf('everyone'),
    ];
    for (const target of targets) expect((await give(id, { target })).status).toBe(201);
    expect((await stored(r.collection, id))!.accessGrants).toHaveLength(targets.length);
  });

  it('taking the one entry away takes the access away', async () => {
    const chapterId = await c.chapter(alice, 'B');
    const id = name === 'chapter' ? chapterId : await c.course(alice, 'K', [chapterId]);
    const target = await targetOf('person');
    const first = await give(id, { target });
    await give(id, { target });
    await c.deliver();
    expect(await c.reads(bart, chapterId)).toBe(200);
    expect((await c.call('delete', `${r.url(id)}/${first.body.id}`, alice)).status).toBe(204);
    await c.deliver();
    expect(await c.reads(bart, chapterId)).toBe(404);
    expect((await c.call('get', r.url(id), alice)).body).toEqual([]);
  });
});

describe('course grants of different reach are both stored (CRS-035)', () => {
  const setup = async () => {
    const course = await c.course(alice, 'K', [await c.chapter(alice, 'A')]);
    const put = await c.call('put', `/api/courses/${course}`, alice, {
      name: 'K',
      chapterIds: (await h.t.db
        .collection<{ _id: string; chapterIds: string[] }>('courses_courses')
        .findOne({ _id: course }))!.chapterIds,
      ownerIds: ['alice', 'dana'],
      version: 2,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    return course;
  };
  const give = (course: string, who: Who) =>
    c.call('post', `/api/courses/${course}/access-grants`, who, { target: { type: 'user', userId: 'bart' } });

  it('two teachers', async () => {
    const course = await setup();
    const first = await give(course, alice);
    const second = await give(course, dana);
    expect(second.body.id).not.toBe(first.body.id);
    expect((await stored('courses_courses', course))!.accessGrants).toHaveLength(2);
  });

  it('a teacher and an admin; two admins’ grants reach the same and are one', async () => {
    const course = await setup();
    await give(course, alice);
    const admin = await give(course, carol);
    expect(admin.body.createdByAdmin).toBe(true);
    const other = await give(course, c.personas.ota);
    expect(other.body.id).toBe(admin.body.id);
    expect((await stored('courses_courses', course))!.accessGrants).toHaveLength(2);
  });
});

describe('a chapter’s inherited grants are not its direct ones', () => {
  it('a direct grant equal to an inherited one is stored, and each goes away on its own', async () => {
    const chapterId = await c.chapter(alice, 'A');
    const course = await c.course(alice, 'K', [chapterId]);
    const target = { type: 'user', userId: 'bart' };
    const inherited = await c.grant(course, alice, target);
    await c.deliver();
    const url = `/api/chapters/${chapterId}/access-grants`;
    const direct = await c.call('post', url, alice, { target });
    const again = await c.call('post', url, alice, { target });
    expect(direct.body.id).not.toBe(inherited);
    expect(again.body.id).toBe(direct.body.id);
    expect((await c.call('get', url, alice)).body.map((g: Entry) => g.origin!.type).sort()).toEqual([
      'course',
      'direct',
    ]);
    expect((await c.call('delete', `${url}/${direct.body.id}`, alice)).status).toBe(204);
    expect(await c.reads(bart, chapterId)).toBe(200);
    expect((await c.call('delete', `/api/courses/${course}/access-grants/${inherited}`, alice)).status).toBe(204);
    await c.deliver();
    expect(await c.reads(bart, chapterId)).toBe(404);
  });
});

describe('access given while publishing to selected readers', () => {
  const publish = async (id: string, extra: object) => {
    const version = (await stored('chapters', id))!.version;
    return c.call('post', `/api/chapters/${id}/publish`, alice, {
      version,
      access: { audience: 'selected', ...extra },
    });
  };
  const url = (id: string) => `/api/chapters/${id}/access-grants`;

  it('a chosen reader who already has the same grant gets no second one; the others do', async () => {
    const id = await c.chapter(alice, 'A', 'draft');
    const first = await c.call('post', url(id), alice, { target: { type: 'user', userId: 'bart' }, validFrom: FROM });
    mark = log.raw().length;
    const res = await publish(id, {
      targets: [
        { type: 'user', userId: 'bart' },
        { type: 'user', userId: 'erik' },
      ],
      validFrom: '2030-01-01T01:00:00+01:00',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = (await c.call('get', url(id), alice)).body as Entry[];
    expect(list.map((g) => g.target.userId)).toEqual(['bart', 'erik']);
    expect(list[0]!.id).toBe(first.body.id);
    expect(audit()).toEqual(['publish:success', 'create:success']);
  });

  it('the same grant after publishing is answered with the one publishing made', async () => {
    const id = await c.chapter(alice, 'A', 'draft');
    expect((await publish(id, { targets: [{ type: 'user', userId: 'bart' }] })).status).toBe(200);
    const [made] = (await c.call('get', url(id), alice)).body as Entry[];
    const again = await c.call('post', url(id), alice, { target: { type: 'user', userId: 'bart' } });
    expect([again.status, again.body.id]).toEqual([201, made!.id]);
    expect((await stored('chapters', id))!.accessGrants).toHaveLength(1);
  });
});
