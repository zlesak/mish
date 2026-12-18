import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { client, COLLECTIONS, expectShape, startHarness, type Harness, type Who } from './courses.fixture';

// Collaboration on chapters, step 1 (ADR 0010 R99–R105, #393) in the app's composition of users, courses and chapters:
// the collaborators of a chapter (CRS-034, AUD-012), the reach of a course grant by its creator (CRS-035) in both
// directions – a share recomputes the inherited grants at once, a revocation takes them away at once (CRS-037) –,
// adding a chapter to a course only when it is the caller's own or shared with her (CRS-036, CHAPTER_NOT_SHARED), what
// the course tells about the reach (CRS-038, CRS-039), the picker's list (SRC-026, myRight) and the owner change
// (R105). The matrix cells of chapter.manage-collaborators: chapters.test.ts (generated).

let h: Harness;
let c: ReturnType<typeof client>;
const log = captureLogger();
let logMark = 0;
const auditLines = () =>
  log
    .raw()
    .slice(logMark)
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => l['event.dataset'] === 'mish.audit');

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
  logMark = log.raw().length;
});

const alice: Who = () => c.personas.alice();
const dana: Who = () => c.personas.dana();
const carol: Who = () => c.personas.carol();
const bart: Who = () => c.personas.bart();
const erik: Who = () => c.personas.erik();
/** A third teacher: neither the owner nor a collaborator. */
const eva: Who = () => c.bearer('eva', ['teacher'], { name: 'Eva Třetí', preferred_username: 'eva' })();

const collaborators = (chapterId: string, who: Who) => c.call('get', `/api/chapters/${chapterId}/collaborators`, who);
const put = (chapterId: string, who: Who, userId: string, body: unknown = { right: 'share' }) =>
  c.call('put', `/api/chapters/${chapterId}/collaborators/${userId}`, who, body);
const version = async (chapterId: string) =>
  (await h.t.db.collection<{ _id: string; version: number }>('chapters').findOne({ _id: chapterId }))?.version;

describe('CRS-034: the owner and the admin manage the collaborators of a chapter', () => {
  it('dana shares ch-d with alice → 200 with the list (name, login, right); the version stays; idempotent; removal', async () => {
    await c.signIn(alice, dana);
    const chD = await c.chapter(dana, 'D');
    const before = await version(chD);
    const res = await put(chD, dana, 'alice');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expectShape('chapter.yaml#/components/schemas/ChapterCollaboratorList', res.body);
    expect(res.body).toEqual({
      elements: [{ userId: 'alice', name: 'Alice Nováková', login: 'alice', right: 'share' }],
    });
    // Collaborators are not content: the version an open editor holds does not change (no 409 for it).
    expect(await version(chD)).toBe(before);
    // The same right again changes nothing and writes no second audit record (AUD-004).
    expect((await put(chD, dana, 'alice')).body.elements).toHaveLength(1);
    expect(auditLines().filter((l) => l['event.action'] === 'chapter.collaborators')).toHaveLength(1);
    for (const who of [dana, carol]) {
      const list = await collaborators(chD, who);
      expect([list.status, list.body.elements.map((e: { userId: string }) => e.userId)]).toEqual([200, ['alice']]);
    }
    expect((await c.call('delete', `/api/chapters/${chD}/collaborators/alice`, dana)).status).toBe(204);
    expect((await collaborators(chD, dana)).body).toEqual({ elements: [] });
    // Removing someone who is not a collaborator: 204, nothing changes, nothing is audited.
    logMark = log.raw().length;
    expect((await c.call('delete', `/api/chapters/${chD}/collaborators/alice`, dana)).status).toBe(204);
    expect(auditLines()).toEqual([]);
    expect(await version(chD)).toBe(before);
  });

  it('the admin manages them too; the list is sorted by name', async () => {
    await c.signIn(alice, dana, eva);
    const chD = await c.chapter(dana, 'D');
    await c.share(chD, carol, 'eva');
    await c.share(chD, carol, 'alice');
    expect((await collaborators(chD, dana)).body.elements.map((e: { name: string }) => e.name)).toEqual([
      'Alice Nováková',
      'Eva Třetí',
    ]);
  });

  it('T-B9-10/12: a collaborator, another teacher → 403 (list, add, remove); a student → 403 ROLE_REQUIRED; no chapter → 404', async () => {
    await c.signIn(alice, dana, eva, bart);
    const chD = await c.chapter(dana, 'D', 'all');
    await c.share(chD, dana, 'alice');
    for (const who of [alice, eva]) {
      expect((await collaborators(chD, who)).status).toBe(403);
      expect((await put(chD, who, 'eva')).status).toBe(403);
      expect((await c.call('delete', `/api/chapters/${chD}/collaborators/alice`, who)).status).toBe(403);
    }
    const student = await collaborators(chD, bart);
    expect([student.status, student.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    expect((await collaborators('000000000000000000000000', carol)).status).toBe(404);
    expect((await collaborators(chD, dana)).body.elements.map((e: { userId: string }) => e.userId)).toEqual(['alice']);
    // The refusals are audited as denied (AUD-005).
    expect(
      auditLines().filter((l) => l['event.outcome'] === 'denied').length,
      JSON.stringify(auditLines()),
    ).toBeGreaterThanOrEqual(6);
  });

  it('422: a student, an unknown user (COLLABORATOR_NOT_TEACHER), the owner (COLLABORATOR_IS_OWNER); 400 for edit and a bad body', async () => {
    await c.signIn(alice, dana, bart);
    const chD = await c.chapter(dana, 'D');
    for (const userId of ['bart', 'ghost']) {
      const res = await put(chD, dana, userId);
      expect([res.status, res.body.code, res.body.errors]).toEqual([
        422,
        'VALIDATION_FAILED',
        [{ parameter: 'userId', code: 'COLLABORATOR_NOT_TEACHER' }],
      ]);
    }
    const self = await put(chD, dana, 'dana');
    expect([self.status, self.body.errors]).toEqual([422, [{ parameter: 'userId', code: 'COLLABORATOR_IS_OWNER' }]]);
    // `edit` comes with step 2 (#394); until then the contract and the server take only `share`.
    for (const body of [{ right: 'edit' }, {}, { right: 'share', extra: 1 }]) {
      const res = await put(chD, dana, 'alice', body);
      expect([res.status, res.body.code], JSON.stringify(body)).toEqual([400, 'REQUEST_INVALID']);
    }
    expect((await put(chD, dana, 'x'.repeat(65))).status).toBe(400);
    expect((await collaborators(chD, dana)).body).toEqual({ elements: [] });
  });

  it('at most 50 collaborators: the 51st → 422 COLLABORATOR_LIMIT_REACHED (maxCollaborators 50); changing one still works', async () => {
    await c.signIn(alice, dana);
    const chD = await c.chapter(dana, 'D');
    const seeded = Array.from({ length: 49 }, (_, i) => ({ userId: `t-${i}`, right: 'share' }));
    await h.t.db.collection('chapters').updateOne({ _id: chD as never }, { $set: { collaborators: seeded } });
    expect((await put(chD, dana, 'alice')).status).toBe(200);
    await h.t.db
      .collection('chapters')
      .updateOne({ _id: chD as never }, { $pull: { collaborators: { userId: 'alice' } } as never });
    await h.t.db
      .collection('chapters')
      .updateOne({ _id: chD as never }, { $push: { collaborators: { userId: 't-49', right: 'share' } } as never });
    const full = await put(chD, dana, 'alice');
    expect([full.status, full.body.errors]).toEqual([
      422,
      [{ parameter: 'userId', code: 'COLLABORATOR_LIMIT_REACHED', params: { maxCollaborators: 50 } }],
    ]);
    // Removing one makes room.
    expect((await c.call('delete', `/api/chapters/${chD}/collaborators/t-0`, dana)).status).toBe(204);
    expect((await put(chD, dana, 'alice')).status).toBe(200);
  });

  it('concurrent adds at 48 collaborators: three teachers at once → two in, one COLLABORATOR_LIMIT_REACHED, never 51', async () => {
    const filip: Who = c.bearer('filip', ['teacher'], { name: 'Filip Čtvrtý', preferred_username: 'filip' });
    await c.signIn(alice, dana, eva, filip);
    const chD = await c.chapter(dana, 'D');
    const seeded = Array.from({ length: 48 }, (_, i) => ({ userId: `t-${i}`, right: 'share' }));
    await h.t.db.collection('chapters').updateOne({ _id: chD as never }, { $set: { collaborators: seeded } });
    const answers = await Promise.all(['alice', 'eva', 'filip'].map((id) => put(chD, dana, id)));
    expect(answers.map((r) => r.status).sort()).toEqual([200, 200, 422]);
    const doc = await h.t.db.collection<{ collaborators: unknown[] }>('chapters').findOne({ _id: chD as never });
    expect(doc?.collaborators).toHaveLength(50);
  });

  it('AUD-012: a change is audited as chapter.collaborators with the collaborator and the old and new right', async () => {
    await c.signIn(alice, dana);
    const chD = await c.chapter(dana, 'D');
    logMark = log.raw().length;
    await c.share(chD, dana, 'alice');
    await c.unshare(chD, carol, 'alice');
    const lines = auditLines().filter((l) => l['event.action'] === 'chapter.collaborators');
    expect(
      lines.map((l) => [
        l['user.id'],
        l['event.outcome'],
        l['mish.entity.type'],
        l['mish.entity.id'],
        l['mish.collaborator.id'],
        l['mish.collaborator.from'],
        l['mish.collaborator.to'],
      ]),
    ).toEqual([
      ['dana', 'success', 'chapter', chD, 'alice', null, 'share'],
      ['carol', 'success', 'chapter', chD, 'alice', 'share', null],
    ]);
  });
});

describe('SRC-026, R99: myRight and the picker’s list (shareable=true)', () => {
  it('alice: own ch-a owner, shared ch-d share; eva none; carol all; a student an empty page and no myRight', async () => {
    await c.signIn(alice, dana, eva, bart);
    await c.chapter(alice, 'A', 'all');
    const chD = await c.chapter(dana, 'D', 'all');
    await c.chapter(dana, 'E', 'all');
    await c.share(chD, dana, 'alice');
    const rights = async (who: Who, url: string) =>
      ((await c.call('get', url, who)).body.elements as { id: string; name: string; myRight?: string | null }[]).map(
        (e) => [e.name, e.myRight],
      );
    expect(await rights(alice, '/api/chapters?shareable=true')).toEqual([
      ['A', 'owner'],
      ['D', 'share'],
    ]);
    expect(await rights(eva, '/api/chapters?shareable=true')).toEqual([]);
    expect(await rights(carol, '/api/chapters?shareable=true')).toEqual([
      ['A', null],
      ['D', null],
      ['E', null],
    ]);
    const student = await c.call('get', '/api/chapters?shareable=true', bart);
    expect([student.status, student.body.total, student.body.elements]).toEqual([200, 0, []]);
    // The plain list and the detail carry myRight for a teacher, never for a student.
    expect(await rights(alice, '/api/chapters')).toEqual([
      ['A', 'owner'],
      ['D', 'share'],
      ['E', null],
    ]);
    expect((await c.call('get', `/api/chapters/${chD}`, alice)).body.myRight).toBe('share');
    expect((await c.call('get', `/api/chapters/${chD}/summary`, dana)).body.myRight).toBe('owner');
    expect((await c.call('get', `/api/chapters/${chD}`, bart)).body).not.toHaveProperty('myRight');
    expect((await c.call('get', '/api/chapters', bart)).body.elements[0]).not.toHaveProperty('myRight');
    expect((await c.call('get', '/api/chapters?shareable=maybe', alice)).status).toBe(400);
  });
});

describe('CRS-035, CRS-037: a course grant reaches a chapter by its creator; a share and a revocation act at once', () => {
  it('dana shares ch-d → alice adds it to K, G ∋ bart reaches it; dana revokes → bart 404 at once; re-share → 200', async () => {
    await c.signIn(alice, dana, bart);
    const chA = await c.chapter(alice, 'A');
    const chD = await c.chapter(dana, 'D');
    const course = await c.course(alice, 'K', [chA]);
    await c.share(chD, dana, 'alice');
    const add = await c.call('put', `/api/courses/${course}`, alice, { name: 'K', chapterIds: [chA, chD], version: 2 });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    const g = await c.group(alice, ['bart']);
    const grant = await c.grant(course, alice, { type: 'group', groupId: g });
    await c.deliver();
    expect([await c.inherited(chA), await c.inherited(chD)]).toEqual([[grant], [grant]]);
    expect([await c.reads(bart, chA), await c.reads(bart, chD)]).toEqual([200, 200]);
    // Revocation: no event, no relay – the chapter's inherited grants are recomputed in the same transaction.
    await c.unshare(chD, dana, 'alice');
    expect(await c.inherited(chD)).toEqual([]);
    expect([await c.reads(bart, chA), await c.reads(bart, chD)]).toEqual([200, 404]);
    // The chapter stays in the course (R102); the course tells who reaches it (CRS-038, CRS-039).
    const page = await c.call('get', `/api/courses/${course}`, alice);
    expect(page.body.chapterIds).toEqual([chA, chD]);
    expect(page.body.chapters.map((x: { grantingOwnerIds: string[] }) => x.grantingOwnerIds)).toEqual([['alice'], []]);
    const grants = await c.call('get', `/api/courses/${course}/access-grants`, alice);
    expect(grants.body.map((x: { unreachedChapterIds: string[] }) => x.unreachedChapterIds)).toEqual([[chD]]);
    // A later course event keeps it out (the projection's rule, not only the recomputation of the share).
    await c.call('put', `/api/courses/${course}`, alice, { name: 'K2', chapterIds: [chD, chA], version: 3 });
    await c.deliver();
    expect(await c.inherited(chD)).toEqual([]);
    // Shared again → reached again, at once.
    await c.share(chD, dana, 'alice');
    expect(await c.inherited(chD)).toEqual([grant]);
    expect(await c.reads(bart, chD)).toBe(200);
  });

  it('T-B9-11: removing the share ‖ alice’s course grant, 10 rounds, any delivery order → never a lasting inherited grant', async () => {
    await c.signIn(alice, dana, bart);
    const chD = await c.chapter(dana, 'D');
    await c.share(chD, dana, 'alice');
    const course = await c.course(alice, 'K', [chD]);
    for (let round = 0; round < 10; round++) {
      if (round > 0) await c.share(chD, dana, 'alice');
      const [granted, removed] = await Promise.all([
        c.call('post', `/api/courses/${course}/access-grants`, alice, { target: { type: 'user', userId: 'bart' } }),
        c.call('delete', `/api/chapters/${chD}/collaborators/alice`, dana),
      ]);
      expect([granted.status, removed.status], `round ${round}`).toEqual([201, 204]);
      // Odd rounds deliver the newest events first.
      if (round % 2 === 1) {
        const pending = await h.t.db
          .collection('kit_outbox')
          .find({ status: 'pending' })
          .sort({ createdAt: -1 })
          .toArray();
        for (const [i, e] of pending.entries())
          await h.t.db.collection('kit_outbox').updateOne({ _id: e._id }, { $set: { availableAt: new Date(i) } });
      }
      await c.deliver();
      expect(await c.inherited(chD), `round ${round}`).toEqual([]);
    }
    expect(await c.reads(bart, chD)).toBe(404);
  });

  it('a co-owner of the course does not widen the reach: alice’s grant only ch-a, dana’s only ch-d, carol’s both', async () => {
    await c.signIn(alice, dana, bart, erik);
    const chA = await c.chapter(alice, 'A');
    const chD = await c.chapter(dana, 'D');
    const course = await c.course(alice, 'K', [chA]);
    const owners = await c.call('put', `/api/courses/${course}`, alice, {
      name: 'K',
      chapterIds: [chA],
      ownerIds: ['alice', 'dana'],
      version: 2,
    });
    expect(owners.status).toBe(200);
    const add = await c.call('put', `/api/courses/${course}`, dana, { name: 'K', chapterIds: [chA, chD], version: 3 });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    const byAlice = await c.grant(course, alice, { type: 'user', userId: 'bart' });
    const byDana = await c.grant(course, dana, { type: 'user', userId: 'erik' });
    const byCarol = await c.grant(course, carol, { type: 'all-authenticated' });
    await c.deliver();
    expect(await c.inherited(chA)).toEqual([byAlice, byCarol].sort());
    expect(await c.inherited(chD)).toEqual([byDana, byCarol].sort());
    const grants = (await c.call('get', `/api/courses/${course}/access-grants`, alice)).body as {
      id: string;
      unreachedChapterIds: string[];
    }[];
    expect(Object.fromEntries(grants.map((x) => [x.id, x.unreachedChapterIds]))).toEqual({
      [byAlice]: [chD],
      [byDana]: [chA],
      [byCarol]: [],
    });
    for (const x of grants) expectShape('course.yaml#/components/schemas/CourseAccessGrant', x);
    const page = await c.call('get', `/api/courses/${course}`, dana);
    expect(page.body.chapters.map((x: { grantingOwnerIds: string[] }) => x.grantingOwnerIds)).toEqual([
      ['alice'],
      ['dana'],
    ]);
    expectShape('course.yaml#/components/schemas/Course', page.body);
    // A student gets no grantingOwnerIds.
    const student = await c.call('get', `/api/courses/${course}`, bart);
    expect(student.body.chapters.every((x: object) => !('grantingOwnerIds' in x))).toBe(true);
  });

  it('the answer of createCourseAccessGrant names the unreached chapters too', async () => {
    await c.signIn(alice, dana);
    const chA = await c.chapter(alice, 'A');
    const chD = await c.chapter(dana, 'D');
    await c.share(chD, dana, 'alice');
    const course = await c.course(alice, 'K', [chA, chD]);
    await c.unshare(chD, dana, 'alice');
    const res = await c.call('post', `/api/courses/${course}/access-grants`, alice, {
      target: { type: 'all-authenticated' },
    });
    expect([res.status, res.body.unreachedChapterIds]).toEqual([201, [chD]]);
  });
});

describe('CRS-036: a teacher adds to a course only her own or a shared chapter (CHAPTER_NOT_SHARED)', () => {
  it('create and update refuse dana’s chapter at its index; nothing is saved; with share 200; carol adds any', async () => {
    await c.signIn(alice, dana);
    const chA = await c.chapter(alice, 'A');
    const chD = await c.chapter(dana, 'D');
    const created = await c.call('post', '/api/courses', alice, { name: 'K', chapterIds: [chA, chD] });
    expect([created.status, created.body.code, created.body.errors]).toEqual([
      422,
      'VALIDATION_FAILED',
      [{ pointer: '/chapterIds/1', code: 'CHAPTER_NOT_SHARED' }],
    ]);
    expect(await h.t.db.collection('courses_courses').countDocuments()).toBe(0);
    const course = await c.course(alice, 'K', [chA]);
    const updated = await c.call('put', `/api/courses/${course}`, alice, {
      name: 'K',
      chapterIds: [chD, chA],
      version: 2,
    });
    expect([updated.status, updated.body.errors]).toEqual([
      422,
      [{ pointer: '/chapterIds/0', code: 'CHAPTER_NOT_SHARED' }],
    ]);
    // The admin adds any chapter to any course (course.edit-others).
    const admin = await c.call('put', `/api/courses/${course}`, carol, {
      name: 'K',
      chapterIds: [chA, chD],
      version: 2,
    });
    expect(admin.status, JSON.stringify(admin.body)).toBe(200);
    // A chapter already in the course is not checked again: alice may reorder and rename.
    const reorder = await c.call('put', `/api/courses/${course}`, alice, {
      name: 'K2',
      chapterIds: [chD, chA],
      version: 3,
    });
    expect(reorder.status, JSON.stringify(reorder.body)).toBe(200);
    // With share it can be added (and after a revocation it stays, R102 – the previous test).
    const course2 = await c.course(alice, 'K2', [chA]);
    await c.share(chD, dana, 'alice');
    const shared = await c.call('put', `/api/courses/${course2}`, alice, {
      name: 'K2',
      chapterIds: [chA, chD],
      version: 2,
    });
    expect(shared.status, JSON.stringify(shared.body)).toBe(200);
  });

  it('a draft chapter of another teacher is CHAPTER_NOT_SHARED, a missing one still CHAPTER_NOT_FOUND', async () => {
    await c.signIn(alice, dana);
    const draft = await c.chapter(dana, 'D', 'draft');
    const res = await c.call('post', '/api/courses', alice, {
      name: 'K',
      chapterIds: [draft, '000000000000000000000000'],
    });
    expect(res.body.errors).toEqual([
      { pointer: '/chapterIds/0', code: 'CHAPTER_NOT_SHARED' },
      { pointer: '/chapterIds/1', code: 'CHAPTER_NOT_FOUND' },
    ]);
  });
});

describe('R105: a change of the chapter’s owner keeps the collaborators, drops the new owner from them', () => {
  it('ch-d shared with alice and eva goes to alice → collaborators [eva], alice’s grant reaches it as the owner’s', async () => {
    await c.signIn(alice, dana, eva, bart);
    const chD = await c.chapter(dana, 'D');
    await c.share(chD, dana, 'alice');
    await c.share(chD, dana, 'eva');
    const course = await c.course(eva, 'K', [chD]);
    const grant = await c.grant(course, eva, { type: 'user', userId: 'bart' });
    await c.deliver();
    expect(await c.inherited(chD)).toEqual([grant]);
    const v = await version(chD);
    const moved = await c.call('put', `/api/chapters/${chD}/owner`, carol, { ownerId: 'alice', version: v });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await collaborators(chD, alice)).body.elements.map((e: { userId: string }) => e.userId)).toEqual(['eva']);
    // eva keeps her share, so her course grant still reaches the chapter; the previous owner gets nothing.
    expect(await c.inherited(chD)).toEqual([grant]);
    expect((await collaborators(chD, dana)).status).toBe(403);
    expect((await c.call('get', `/api/chapters/${chD}`, dana)).body.myRight).toBeNull();
  });
});

describe('migration 20261220000000: the index of the picker’s shared chapters', () => {
  it('chapters has collaborators_userId (the harness ran the migrations)', async () => {
    const indexes = await h.t.db.collection('chapters').indexes();
    expect(indexes.find((i) => i.name === 'collaborators_userId')?.key).toEqual({ 'collaborators.userId': 1 });
  });
});
