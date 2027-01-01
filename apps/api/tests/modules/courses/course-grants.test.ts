import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { OUTBOX_COLLECTION, type EventEnvelope, type OutboxDocument } from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { UsersPublicApi } from '../../../src/modules/users';
import { client, COLLECTIONS, expectShape, startHarness, type Harness, type Who } from './courses.fixture';

// Course grants written out to chapters (PV-3, ADR 0009 R85, R86; CRS-005, CRS-027…029, CRS-035, S1, S2) through the
// outbox and the `chapters` consumer of course events, in the app's composition: the reach by the grant's creator
// (ADR 0010 R100, Q13 no: her own and shared chapters, an admin's grant to all; shares: chapter-collaborators.test.ts),
// chapters added and removed, revocation, deletion and its tombstone, the race "grant course ‖ delete course",
// redelivery and out-of-order delivery, a change of a chapter's owner, a deleted group, and the cost of reading a
// chapter with 50 inherited grants.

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
const outbox = () => h.t.db.collection<OutboxDocument>(OUTBOX_COLLECTION);
const projection = (id: string) =>
  h.t.db.collection<{ _id: string; deletedAtVersion: number | null }>('chapters_courses').findOne({ _id: id });

/**
 * Puts a copy of an event back into the outbox under a fresh eventId and delivers it: a redelivery the relay's dedup
 * record cannot catch, so only the consumer's own idempotence keeps the result the same.
 */
async function redeliver(envelope: EventEnvelope): Promise<void> {
  const eventId = randomUUID();
  await outbox().insertOne({
    _id: eventId,
    envelope: { ...envelope, eventId },
    status: 'pending',
    attempts: 0,
    availableAt: new Date(0),
    leaseUntil: null,
    leaseOwner: null,
    createdAt: new Date(),
  });
  await c.deliver();
}

/**
 * A course of `owner` with `own` chapters and, put in by the admin (course.edit-others may add any chapter, CRS-036),
 * `foreign` ones the owner neither owns nor has a right to.
 */
async function courseWithForeign(owner: Who, own: string[], foreign: string[]): Promise<string> {
  const course = await c.course(owner, 'K', own);
  const put = await c.call('put', `/api/courses/${course}`, carol, {
    name: 'K',
    chapterIds: [...own, ...foreign],
    version: 2,
  });
  expect(put.status, JSON.stringify(put.body)).toBe(200);
  return course;
}

describe('CRS-035 (ADR 0010 R100, Q13 no): a course grant reaches the chapters its creator owns or shares; an admin’s all', () => {
  it('alice’s course [ch-a (alice), ch-d (dana, put in by carol)] granted to G ∋ bart → only ch-a inherits; bart ch-a 200, ch-d 404', async () => {
    await c.signIn(bart);
    const chA = await c.chapter(alice, 'A');
    const chD = await c.chapter(dana, 'D');
    const course = await courseWithForeign(alice, [chA], [chD]);
    const g = await c.group(alice, ['bart']);
    const grant = await c.grant(course, alice, { type: 'group', groupId: g });
    // Before the consumer runs nothing is inherited (eventual, docs/events.md).
    expect(await c.reads(bart, chA)).toBe(404);
    await c.deliver();
    expect(await c.inherited(chA)).toEqual([grant]);
    expect(await c.inherited(chD)).toEqual([]);
    expect([await c.reads(bart, chA), await c.reads(bart, chD)]).toEqual([200, 404]);
    // The chapter's grant list shows the inherited grant with its origin; it cannot be deleted there (CRS-005).
    const list = await c.call('get', `/api/chapters/${chA}/access-grants`, alice);
    expect(list.body).toEqual([
      expect.objectContaining({
        id: grant,
        target: { type: 'group', groupId: g },
        origin: { type: 'course', courseId: course, courseGrantId: grant },
        creatorId: 'alice',
      }),
    ]);
    const del = await c.call('delete', `/api/chapters/${chA}/access-grants/${grant}`, alice);
    expect([del.status, del.body.code, del.body.params]).toEqual([409, 'GRANT_INHERITED', { courseId: course }]);
    // The student's course page shows only ch-a (CRS-006).
    expect((await c.call('get', `/api/courses/${course}`, bart)).body.chapterIds).toEqual([chA]);
  });

  it('the same grant created by carol (admin, createdByAdmin) reaches both chapters', async () => {
    await c.signIn(bart);
    const chA = await c.chapter(alice, 'A');
    const chD = await c.chapter(dana, 'D');
    const course = await courseWithForeign(alice, [chA], [chD]);
    const g = await c.group(alice, ['bart']);
    const grant = await c.grant(course, carol, { type: 'group', groupId: g });
    await c.deliver();
    expect([await c.inherited(chA), await c.inherited(chD)]).toEqual([[grant], [grant]]);
    expect([await c.reads(bart, chA), await c.reads(bart, chD)]).toEqual([200, 200]);
  });

  it('dana cannot put alice’s chapter into her course (CHAPTER_NOT_SHARED); put in by carol, dana’s grant to erik still does not reach it (exit-pv1 2.)', async () => {
    await c.signIn(erik);
    const alices = await c.chapter(alice, 'Alicina');
    const danas = await c.chapter(dana, 'Danina');
    const refused = await c.call('post', '/api/courses', dana, { name: 'Danin kurz', chapterIds: [alices, danas] });
    expect([refused.status, refused.body.errors]).toEqual([
      422,
      [{ pointer: '/chapterIds/0', code: 'CHAPTER_NOT_SHARED' }],
    ]);
    const course = await c.course(dana, 'Danin kurz', [danas]);
    const put = await c.call('put', `/api/courses/${course}`, carol, {
      name: 'Danin kurz',
      chapterIds: [alices, danas],
      version: 2,
    });
    expect(put.status).toBe(200);
    await c.grant(course, dana, { type: 'user', userId: 'erik' });
    await c.deliver();
    expect(await c.inherited(alices)).toEqual([]);
    expect([await c.reads(erik, alices), await c.reads(erik, danas)]).toEqual([404, 200]);
    // The course page tells dana whose grants reach each chapter (CRS-038): nobody's but an admin's for alice's.
    const page = await c.call('get', `/api/courses/${course}`, dana);
    expect(page.body.chapters.map((x: { grantingOwnerIds: string[] }) => x.grantingOwnerIds)).toEqual([[], ['dana']]);
    expect((await c.call('get', `/api/courses/${course}`, erik)).body.chapterIds).toEqual([danas]);
  });

  it('R100: a co-owner added to the course does not bring her chapters under the other owner’s grants; her own grant reaches them', async () => {
    await c.signIn(alice, dana, erik);
    const chD = await c.chapter(dana, 'D');
    const course = await courseWithForeign(alice, [], [chD]);
    const grant = await c.grant(course, alice, { type: 'user', userId: 'erik' });
    await c.deliver();
    expect(await c.inherited(chD)).toEqual([]);
    const put = await c.call('put', `/api/courses/${course}`, alice, {
      name: 'K',
      chapterIds: [chD],
      ownerIds: ['alice', 'dana'],
      version: 3,
    });
    expect(put.status).toBe(200);
    await c.deliver();
    // Being a co-owner of the course changes nothing (alice created the grant, she has no right to ch-d) …
    expect(await c.inherited(chD)).toEqual([]);
    expect(await c.reads(erik, chD)).toBe(404);
    // … dana’s own grant reaches her chapter, and only hers.
    const danas = await c.grant(course, dana, { type: 'user', userId: 'erik' });
    await c.deliver();
    expect(await c.inherited(chD)).toEqual([danas]);
    expect(await c.inherited(chD)).not.toContain(grant);
    // Removing the co-owner changes the reach neither way: her grant stays and reaches by her own right (R100, R104).
    const current = await c.call('get', `/api/courses/${course}`, alice);
    const removed = await c.call('put', `/api/courses/${course}`, alice, {
      name: 'K',
      chapterIds: [chD],
      ownerIds: ['alice'],
      version: current.body.version,
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    await c.deliver();
    expect(await c.inherited(chD)).toEqual([danas]);
    expect(await c.reads(erik, chD)).toBe(200);
  });
});

describe('CRS-027: chapters added to and removed from a granted course', () => {
  it('an added chapter inherits after the consumer; a removed one loses it, its direct grants stay', async () => {
    await c.signIn(bart);
    const a = await c.chapter(alice, 'A');
    const b = await c.chapter(alice, 'B', 'all');
    const course = await c.course(alice, 'K', [a]);
    const grant = await c.grant(course, alice, { type: 'user', userId: 'bart' });
    await c.deliver();
    const add = await c.call('put', `/api/courses/${course}`, alice, { name: 'K', chapterIds: [a, b], version: 2 });
    expect(add.status).toBe(200);
    await c.deliver();
    expect([await c.inherited(a), await c.inherited(b)]).toEqual([[grant], [grant]]);
    await c.call('put', `/api/courses/${course}`, alice, { name: 'K', chapterIds: [b], version: 3 });
    await c.deliver();
    expect([await c.inherited(a), await c.inherited(b)]).toEqual([[], [grant]]);
    expect(await c.reads(bart, a)).toBe(404);
    // b keeps its direct "all signed-in" grant next to the inherited one.
    const grants = (await c.call('get', `/api/chapters/${b}/access-grants`, alice)).body as {
      origin: { type: string };
    }[];
    expect(grants.map((g) => g.origin.type).sort()).toEqual(['course', 'direct']);
  });
});

describe('CRS-028: revocation, deletion and the tombstone', () => {
  it('revoking the course grant removes the inherited grants; deleting the course removes all and leaves a tombstone', async () => {
    await c.signIn(bart, erik);
    const a = await c.chapter(alice, 'A');
    const course = await c.course(alice, 'K', [a]);
    const g1 = await c.grant(course, alice, { type: 'user', userId: 'bart' });
    const g2 = await c.grant(course, alice, { type: 'user', userId: 'erik' });
    await c.deliver();
    expect(await c.inherited(a)).toEqual([g1, g2].sort());
    expect((await c.call('delete', `/api/courses/${course}/access-grants/${g1}`, alice)).status).toBe(204);
    await c.deliver();
    expect(await c.inherited(a)).toEqual([g2]);
    expect((await c.call('delete', `/api/courses/${course}`, alice)).status).toBe(204);
    await c.deliver();
    expect(await c.inherited(a)).toEqual([]);
    expect([await c.reads(bart, a), await c.reads(erik, a)]).toEqual([404, 404]);
    expect((await projection(course))?.deletedAtVersion).toBe(5);
    // The chapter itself stays.
    expect((await c.call('get', `/api/chapters/${a}`, alice)).status).toBe(200);
  });

  it('CourseAccessGranted delivered after CourseDeleted (out of order) writes nothing', async () => {
    await c.signIn(bart);
    const a = await c.chapter(alice, 'A');
    const course = await c.course(alice, 'K', [a]);
    await c.deliver();
    await c.grant(course, alice, { type: 'user', userId: 'bart' });
    expect((await c.call('delete', `/api/courses/${course}`, alice)).status).toBe(204);
    // The grant's event waits (as after a failed attempt); the deletion goes first.
    await outbox().updateOne(
      { 'envelope.type': 'CourseAccessGranted' },
      { $set: { availableAt: new Date(Date.now() + 60_000) } },
    );
    await c.deliver();
    await outbox().updateOne({ 'envelope.type': 'CourseAccessGranted' }, { $set: { availableAt: new Date(0) } });
    await c.deliver();
    expect(await outbox().countDocuments({ status: { $ne: 'published' } })).toBe(0);
    expect(await c.inherited(a)).toEqual([]);
    expect(await c.reads(bart, a)).toBe(404);
  });

  it('S2: grant course ‖ delete course, 10 rounds, any delivery order → never a lasting inherited grant', async () => {
    await c.signIn(bart);
    const a = await c.chapter(alice, 'A');
    for (let round = 0; round < 10; round++) {
      const course = await c.course(alice, `K${round}`, [a]);
      const [granted, deleted] = await Promise.all([
        c.call('post', `/api/courses/${course}/access-grants`, alice, { target: { type: 'user', userId: 'bart' } }),
        c.call('delete', `/api/courses/${course}`, alice),
      ]);
      expect([204]).toContain(deleted.status);
      expect([201, 404]).toContain(granted.status);
      // Odd rounds deliver the newest events first.
      if (round % 2 === 1) {
        const pending = await outbox().find({ status: 'pending' }).sort({ createdAt: -1 }).toArray();
        for (const [i, e] of pending.entries())
          await outbox().updateOne({ _id: e._id }, { $set: { availableAt: new Date(i) } });
      }
      await c.deliver();
      expect(await c.inherited(a), `round ${round}`).toEqual([]);
    }
    expect(await c.reads(bart, a)).toBe(404);
  });
});

describe('the consumer is idempotent (redelivery) and order-independent', () => {
  it('the same CourseAccessGranted handled twice (dedup record lost) → one inherited grant; a late one after revoke → none', async () => {
    await c.signIn(bart);
    const a = await c.chapter(alice, 'A');
    const course = await c.course(alice, 'K', [a]);
    const grant = await c.grant(course, alice, { type: 'user', userId: 'bart' });
    const envelope = (await outbox().findOne({ 'envelope.type': 'CourseAccessGranted' }))!.envelope;
    await c.deliver();
    await redeliver(envelope);
    expect(await c.inherited(a)).toEqual([grant]);
    expect((await c.call('delete', `/api/courses/${course}/access-grants/${grant}`, alice)).status).toBe(204);
    await c.deliver();
    await redeliver(envelope);
    expect(await c.inherited(a)).toEqual([]);
  });

  it('an older CourseChaptersChanged after a newer one changes nothing (layout by version)', async () => {
    await c.signIn(bart);
    const a = await c.chapter(alice, 'A');
    const b = await c.chapter(alice, 'B');
    const course = await c.course(alice, 'K', [a]);
    const grant = await c.grant(course, alice, { type: 'user', userId: 'bart' });
    await c.call('put', `/api/courses/${course}`, alice, { name: 'K', chapterIds: [b], version: 2 });
    // Deliver newest first.
    const pending = await outbox().find({ status: 'pending' }).sort({ createdAt: -1 }).toArray();
    for (const [i, e] of pending.entries())
      await outbox().updateOne({ _id: e._id }, { $set: { availableAt: new Date(i) } });
    await c.deliver();
    expect([await c.inherited(a), await c.inherited(b)]).toEqual([[], [grant]]);
  });

  it('a malformed course event is dead-lettered at once, not retried (no projection)', async () => {
    await redeliver({
      eventId: 'x',
      type: 'CourseAccessGranted',
      version: 1,
      occurredAt: new Date(),
      correlationId: 'x',
      aggregate: { type: 'course', id: 'k' },
      data: { courseId: 'k', version: 1, grantId: 'g', target: { type: 'user' }, chapterIds: [], ownerIds: [] },
    });
    // A grant event without creatorId is malformed too (no fallback into a user field).
    await redeliver({
      eventId: 'y',
      type: 'CourseAccessGranted',
      version: 1,
      occurredAt: new Date(),
      correlationId: 'y',
      aggregate: { type: 'course', id: 'k' },
      data: {
        courseId: 'k',
        version: 1,
        grantId: 'g',
        target: { type: 'all-authenticated' },
        validFrom: null,
        validTo: null,
        createdByAdmin: false,
        chapterIds: [],
        ownerIds: ['alice'],
      },
    });
    expect(
      await outbox()
        .find({ status: { $ne: 'published' } }, { projection: { status: 1, attempts: 1 } })
        .toArray(),
    ).toEqual([
      { _id: expect.any(String), status: 'dead', attempts: 1 },
      { _id: expect.any(String), status: 'dead', attempts: 1 },
    ]);
    expect(await projection('k')).toBeNull();
  });

  it('an interval whose offset leaves the four-digit years is written and inherited like any other', async () => {
    await c.signIn(bart);
    const chapter = await c.chapter(alice, 'A');
    const course = await c.course(alice, 'K', [chapter]);
    const created = await c.call('post', `/api/courses/${course}/access-grants`, alice, {
      target: { type: 'user', userId: 'bart' },
      validFrom: '0000-01-01T00:00:00+01:00',
      validTo: '9999-12-31T23:59:59-01:00',
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    await c.deliver();
    expect(await c.inherited(chapter)).toEqual([created.body.id]);
    expect(await outbox().countDocuments({ status: { $ne: 'published' } })).toBe(0);
  });

  it('a subject longer than 64 characters (OIDC allows 255) grants and inherits like any other', async () => {
    const long = `f:${randomUUID()}:${'a'.repeat(40)}`;
    const teacher: Who = () => c.bearer(long, ['teacher'], { name: 'Long', preferred_username: 'long' })();
    await c.signIn(bart, teacher);
    const chapter = await c.chapter(teacher, 'Dlouhý');
    const course = await c.course(teacher, 'K', [chapter]);
    const grant = await c.grant(course, teacher, { type: 'user', userId: 'bart' });
    await c.deliver();
    expect(await c.inherited(chapter)).toEqual([grant]);
    expect(await outbox().countDocuments({ status: { $ne: 'published' } })).toBe(0);
  });
});

describe('CRS-029 (S1): a change of a chapter’s owner recomputes its inherited grants', () => {
  it('ch-d moves from dana to alice (creator of the course grant) → inherits; back to dana → loses it', async () => {
    await c.signIn(alice, dana, bart);
    const chD = await c.chapter(dana, 'D');
    const course = await courseWithForeign(alice, [], [chD]);
    const grant = await c.grant(course, alice, { type: 'user', userId: 'bart' });
    await c.deliver();
    expect(await c.inherited(chD)).toEqual([]);
    const toAlice = await c.call('put', `/api/chapters/${chD}/owner`, carol, { ownerId: 'alice', version: 2 });
    expect(toAlice.status, JSON.stringify(toAlice.body)).toBe(200);
    expect(await c.inherited(chD)).toEqual([grant]);
    expect(await c.reads(bart, chD)).toBe(200);
    const back = await c.call('put', `/api/chapters/${chD}/owner`, carol, { ownerId: 'dana', version: 3 });
    expect(back.status).toBe(200);
    expect(await c.inherited(chD)).toEqual([]);
    expect(await c.reads(bart, chD)).toBe(404);
    // ChapterUpdated names the new owner (docs/events.md, PV-3).
    const updated = await outbox().find({ 'envelope.type': 'ChapterUpdated', 'envelope.aggregate.id': chD }).toArray();
    expect(updated.map((e) => (e.envelope.data as { ownerId: string }).ownerId).slice(-2)).toEqual(['alice', 'dana']);
  });
});

describe('CRS-044: a course grant names who gave it to those who manage the course’s access, and to nobody else', () => {
  /** alice’s and dana’s course with a grant of each to all signed-in users, and one of the admin’s. */
  async function twoOwners() {
    await c.signIn(alice, dana, carol, bart);
    const chapter = await c.chapter(alice, 'A');
    const course = await c.course(alice, 'K', [chapter]);
    const put = await c.call('put', `/api/courses/${course}`, alice, {
      name: 'K',
      chapterIds: [chapter],
      ownerIds: ['alice', 'dana'],
      version: 2,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const everyone = { type: 'all-authenticated' };
    const url = `/api/courses/${course}/access-grants`;
    const answered: (string | null)[] = [];
    for (const who of [alice, dana, carol]) {
      const res = await c.call('post', url, who, { target: everyone });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expectShape('course.yaml#/components/schemas/CourseAccessGrant', res.body);
      answered.push((res.body as { creatorName: string | null }).creatorName);
    }
    return { course, url, answered };
  }
  const names = async (url: string, who: Who) => {
    const res = await c.call('get', url, who);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    for (const grant of res.body as unknown[]) expectShape('course.yaml#/components/schemas/CourseAccessGrant', grant);
    return (res.body as { creatorId: string; creatorName: string | null }[]).map((g) => [g.creatorId, g.creatorName]);
  };

  it('an owner and an admin read the teachers’ names; an admin’s grant has none; one read of the names per list', async () => {
    const { url, answered } = await twoOwners();
    // createCourseAccessGrant answers with the name as the list does.
    expect(answered).toEqual(['Alice Nováková', 'Dana Učitelka', null]);
    const read = vi.spyOn(h.app.get(UsersPublicApi, { strict: false }), 'displayNames');
    const expected = [
      ['alice', 'Alice Nováková'],
      ['dana', 'Dana Učitelka'],
      ['carol', null],
    ];
    expect(await names(url, alice)).toEqual(expected);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await names(url, carol)).toEqual(expected);
    read.mockRestore();
  });

  it('a giver who is no longer known (#110) has a null name, also after she left the course', async () => {
    const { course, url } = await twoOwners();
    const put = await c.call('put', `/api/courses/${course}`, alice, {
      name: 'K',
      chapterIds: (await c.call('get', `/api/courses/${course}`, alice)).body.chapterIds,
      ownerIds: ['alice'],
      version: 3,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await names(url, alice))[1]).toEqual(['dana', 'Dana Učitelka']);
    await h.app.get(UsersPublicApi, { strict: false }).erase('dana');
    expect((await names(url, alice))[1]).toEqual(['dana', null]);
  });

  it('a student and a teacher who does not own the course get neither the list nor the name anywhere', async () => {
    const { course, url } = await twoOwners();
    await c.deliver();
    const put = await c.call('put', `/api/courses/${course}`, alice, {
      name: 'K',
      chapterIds: (await c.call('get', `/api/courses/${course}`, alice)).body.chapterIds,
      ownerIds: ['alice'],
      version: 3,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    for (const who of [bart, dana]) expect((await c.call('get', url, who)).status).toBe(403);
    for (const path of ['/api/courses', `/api/courses/${course}`]) {
      const res = await c.call('get', path, bart);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('Dana Učitelka');
    }
  });
});

describe('CRS-020 with courses: a deleted group', () => {
  it('deleting G removes the grants inherited from a course grant to G, and later course events do not restore them', async () => {
    await c.signIn(bart);
    const a = await c.chapter(alice, 'A');
    const b = await c.chapter(alice, 'B');
    const course = await c.course(alice, 'K', [a]);
    const g = await c.group(alice, ['bart']);
    const grant = await c.grant(course, alice, { type: 'group', groupId: g });
    await c.deliver();
    expect(await c.inherited(a)).toEqual([grant]);
    expect((await c.call('delete', `/api/groups/${g}`, alice)).status).toBe(204);
    await c.deliver();
    expect(await c.inherited(a)).toEqual([]);
    await c.call('put', `/api/courses/${course}`, alice, { name: 'K', chapterIds: [a, b], version: 2 });
    await c.deliver();
    expect([await c.inherited(a), await c.inherited(b)]).toEqual([[], []]);
  });
});

describe('measured: reading a chapter with 50 inherited grants (integration, ciMs)', () => {
  it('getChapter p95 with 50 inherited grants (bart in the last group) stays far below 300 ms', async () => {
    await c.signIn(bart);
    const a = await c.chapter(alice, 'A');
    const course = await c.course(alice, 'K', [a]);
    const groupIds: string[] = [];
    for (let i = 0; i < 50; i++) groupIds.push(await c.group(alice, i === 49 ? ['bart'] : []));
    for (const g of groupIds) await c.grant(course, alice, { type: 'group', groupId: g });
    await c.deliver();
    expect(await c.inherited(a)).toHaveLength(50);
    const headers = await bart();
    const once = async () => {
      const begin = performance.now();
      const res = await c.http().get(`/api/chapters/${a}`).set(headers);
      expect(res.status).toBe(200);
      return performance.now() - begin;
    };
    for (let i = 0; i < 10; i++) await once();
    const series: number[] = [];
    for (let i = 0; i < 100; i++) series.push(await once());
    const pct = (p: number) => [...series].sort((x, y) => x - y)[Math.ceil(series.length * p) - 1]!;
    console.info(
      `getChapter with 50 inherited grants p50/p95 (100): ${pct(0.5).toFixed(2)}/${pct(0.95).toFixed(2)} ms`,
    );
    expect(pct(0.95)).toBeLessThan(ciMs(300));
    // Only the setup needs the room: 50 groups and 50 course grants through the API, 110 measured reads. Alone it takes
    // about 3 s; under the full suite it went past the default 5 s (not the measured p95, which stays ~10 ms).
  }, 30_000);
});
