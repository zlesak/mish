import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { parse } from 'yaml';
import { cellCases, requiredRoles, type CellCase } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { CoursesPublicApi } from '../../../src/modules/courses/index';
import { COURSES_COLLECTION, MAX_COURSES_PER_OWNER, type CourseDocument } from '../../../src/modules/courses/course';
import {
  client,
  COLLECTIONS,
  expectShape,
  matrix,
  repoRoot,
  startHarness,
  type Harness,
  type Who,
} from './courses.fixture';
import {
  AUTHORS,
  AUTHORS_ASCENDING,
  EMPTY_AFTER_FOLDING,
  HITS,
  MISSES,
  SEARCHED_NAME,
} from '../../shared/name-queries';

// Courses (PV-3, ADR 0009 R85, R86) over HTTP in the app's composition: CRUD, ordered chapters, Q10 A, Q15 with the
// last owner and OWNER_NOT_TEACHER, the CRS-031 limits, Moje kurzy (CRS-030), the student view of a course (CRS-006,
// D7 404), course grants as resources, every matrix cell of course.* (generated) and the persona table (student,
// alice, dana, carol). Writing the grants out to chapters: course-grants.test.ts.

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

const courses = () => h.t.db.collection<CourseDocument>(COURSES_COLLECTION);
const alice: Who = () => c.personas.alice();
const dana: Who = () => c.personas.dana();
const carol: Who = () => c.personas.carol();
const bart: Who = () => c.personas.bart();
const erik: Who = () => c.personas.erik();

/** A stored course document for `owner` (bulk seeding of the limit tests; no events). */
function seededCourse(owner: string, i: number): CourseDocument {
  const now = new Date();
  return {
    _id: new ObjectId().toHexString(),
    name: `Kurz ${i}`,
    nameKey: `kurz ${i}`,
    description: null,
    state: 'draft',
    ownerIds: [owner],
    chapterIds: [],
    accessGrants: [],
    creatorId: owner,
    creatorName: null,
    creatorNameKey: '',
    created: now,
    updated: now,
    version: 1,
    revision: 1,
  };
}

// ----------------------------------------------------------------------------------------------- create / update

describe('createCourse and updateCourse (CRS-004, CRS-024, CRS-031)', () => {
  it('alice creates „Dolní končetina“ [A, B] → 201, Location, draft, owner alice, chapters in order', async () => {
    await c.signIn(alice);
    const a = await c.chapter(alice, 'A');
    const b = await c.chapter(alice, 'B', 'draft');
    const res = await c.call('post', '/api/courses', alice, {
      name: '  Dolní končetina ',
      description: 'Semestr',
      chapterIds: [b, a],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.headers['location']).toBe(`/api/courses/${res.body.id}`);
    expect(res.body).toMatchObject({
      name: 'Dolní končetina',
      description: 'Semestr',
      state: 'draft',
      ownerIds: ['alice'],
      chapterIds: [b, a],
      creatorId: 'alice',
      creatorName: 'Alice Nováková',
      version: 1,
    });
    expect(res.body.chapters).toEqual([
      { chapterId: b, name: 'B', state: 'draft', accessible: true, grantingOwnerIds: ['alice'], otherAccess: false },
      {
        chapterId: a,
        name: 'A',
        state: 'published',
        accessible: true,
        grantingOwnerIds: ['alice'],
        otherAccess: false,
      },
    ]);
    expect(res.body.chapters.filter((c: object) => 'mainModelPictureId' in c)).toEqual([]);
    expectShape('course.yaml#/components/schemas/Course', res.body);
    expect(auditLines().map((l) => [l['event.action'], l['event.outcome'], l['mish.entity.type']])).toContainEqual([
      'course.create',
      'success',
      'course',
    ]);
  });

  it('CRS-004: a missing chapter → 422 CHAPTER_NOT_FOUND at its index; duplicates and the 101st chapter → 400', async () => {
    const a = await c.chapter(alice, 'A');
    const missing = await c.call('post', '/api/courses', alice, { name: 'K', chapterIds: [a, 'nope'] });
    expect([missing.status, missing.body.code, missing.body.errors]).toEqual([
      422,
      'VALIDATION_FAILED',
      [{ pointer: '/chapterIds/1', code: 'CHAPTER_NOT_FOUND' }],
    ]);
    const dup = await c.call('post', '/api/courses', alice, { name: 'K', chapterIds: [a, a] });
    expect([dup.status, dup.body.code]).toEqual([400, 'REQUEST_INVALID']);
    const many = Array.from({ length: 101 }, (_, i) => `c${i}`);
    const over = await c.call('post', '/api/courses', alice, { name: 'K', chapterIds: many });
    expect([over.status, over.body.code]).toEqual([400, 'REQUEST_INVALID']);
    const blank = await c.call('post', '/api/courses', alice, { name: '   ', chapterIds: [] });
    expect([blank.status, blank.body.errors]).toEqual([422, [{ pointer: '/name', code: 'REQUIRED' }]]);
    expect(await courses().countDocuments()).toBe(0);
  });

  it('D2: carol (admin without teacher) and bart may not create a course (403 ROLE_REQUIRED)', async () => {
    for (const who of [carol, bart]) {
      const res = await c.call('post', '/api/courses', who, { name: 'K', chapterIds: [] });
      expect([res.status, res.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    }
  });

  it('updateCourse: name, order and state over the version; a stale version → 409 VERSION_CONFLICT', async () => {
    const a = await c.chapter(alice, 'A');
    const b = await c.chapter(alice, 'B');
    const id = await c.course(alice, 'K', [a, b], false);
    const put = await c.call('put', `/api/courses/${id}`, alice, {
      name: 'K2',
      chapterIds: [b, a],
      state: 'published',
      version: 1,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body).toMatchObject({ name: 'K2', chapterIds: [b, a], state: 'published', version: 2 });
    const stale = await c.call('put', `/api/courses/${id}`, alice, { name: 'K3', chapterIds: [a], version: 1 });
    expect([stale.status, stale.body.code, stale.body.params]).toEqual([
      409,
      'VERSION_CONFLICT',
      { currentVersion: 2, savedBySelf: true },
    ]);
  });

  it('CRS-024 (Q15): alice adds dana → [alice, dana], audited course.owners; bart (no teacher) → 422; [] → 400', async () => {
    await c.signIn(alice, dana, bart);
    const id = await c.course(alice, 'K', [], false);
    const add = await c.call('put', `/api/courses/${id}`, alice, {
      name: 'K',
      chapterIds: [],
      ownerIds: ['alice', 'dana'],
      version: 1,
    });
    expect(add.status, JSON.stringify(add.body)).toBe(200);
    expect(add.body.ownerIds).toEqual(['alice', 'dana']);
    expect(auditLines().filter((l) => l['event.action'] === 'course.owners')).toHaveLength(1);
    const student = await c.call('put', `/api/courses/${id}`, alice, {
      name: 'K',
      chapterIds: [],
      ownerIds: ['alice', 'bart'],
      version: 2,
    });
    expect([student.status, student.body.errors]).toEqual([
      422,
      [{ pointer: '/ownerIds/1', code: 'OWNER_NOT_TEACHER' }],
    ]);
    const unknown = await c.call('put', `/api/courses/${id}`, alice, {
      name: 'K',
      chapterIds: [],
      ownerIds: ['nobody'],
      version: 2,
    });
    expect([unknown.status, unknown.body.errors?.[0]?.code]).toEqual([422, 'OWNER_NOT_TEACHER']);
    // The last owner cannot be removed: ownerIds stays non-empty (CRS-024, contract minItems 1).
    const none = await c.call('put', `/api/courses/${id}`, alice, {
      name: 'K',
      chapterIds: [],
      ownerIds: [],
      version: 2,
    });
    expect([none.status, none.body.code, none.body.errors?.[0]?.pointer]).toEqual([
      400,
      'REQUEST_INVALID',
      '/ownerIds',
    ]);
    expect((await courses().findOne({ _id: id }))?.ownerIds).toEqual(['alice', 'dana']);
    // dana (now an owner) removes alice: one owner is left, allowed.
    const self = await c.call('put', `/api/courses/${id}`, dana, {
      name: 'K',
      chapterIds: [],
      ownerIds: ['dana'],
      version: 2,
    });
    expect(self.status, JSON.stringify(self.body)).toBe(200);
  });

  it('CRS-024: dana without ownership → 403 (also for owners); carol (admin) manages owners → 200', async () => {
    await c.signIn(alice, dana);
    const id = await c.course(alice, 'K', [], false);
    for (const body of [
      { name: 'Jinak', chapterIds: [], version: 1 },
      { name: 'K', chapterIds: [], ownerIds: ['alice', 'dana'], version: 1 },
    ]) {
      const res = await c.call('put', `/api/courses/${id}`, dana, body);
      expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
    }
    const admin = await c.call('put', `/api/courses/${id}`, carol, {
      name: 'K',
      chapterIds: [],
      ownerIds: ['dana'],
      version: 1,
    });
    expect([admin.status, admin.body.ownerIds]).toEqual([200, ['dana']]);
  });

  it('CRS-004: a chapter of the course deleted since is dropped on the next save, not refused', async () => {
    const a = await c.chapter(alice, 'A');
    const b = await c.chapter(alice, 'B');
    const id = await c.course(alice, 'K', [a, b], false);
    expect((await c.call('delete', `/api/chapters/${b}?version=2`, alice)).status).toBe(204);
    const get = await c.call('get', `/api/courses/${id}`, alice);
    expect(get.body.chapterIds).toEqual([a]);
    const put = await c.call('put', `/api/courses/${id}`, alice, { name: 'K', chapterIds: [a, b], version: 1 });
    expect([put.status, put.body.chapterIds]).toEqual([200, [a]]);
  });
});

describe('the bounds of the code are the contract’s (DEVCR-PV-3 MAJOR-2)', () => {
  const schema = (name: string) => {
    const contract = parse(fs.readFileSync(path.join(repoRoot, 'docs/api/course.yaml'), 'utf8')) as {
      components: { schemas: Record<string, Record<string, unknown>> };
    };
    return contract.components.schemas[name]!;
  };

  it('course.yaml: name ≤ 200, description ≤ 2000, chapterIds ≤ 100, ownerIds 1…50 of ≤ 255 characters', () => {
    const input = schema('CourseInput')['properties'] as Record<string, Record<string, unknown>>;
    expect([input['name']!['maxLength'], input['description']!['maxLength'], input['chapterIds']!['maxItems']]).toEqual(
      [200, 2000, 100],
    );
    const update = (schema('CourseUpdate')['allOf'] as { properties?: Record<string, Record<string, unknown>> }[])
      .map((part) => part.properties?.['ownerIds'])
      .find((x) => x !== undefined)!;
    expect([update['minItems'], update['maxItems'], (update['items'] as Record<string, unknown>)['maxLength']]).toEqual(
      [1, 50, 255],
    );
  });

  it('the server refuses beyond them with 400 and accepts exactly at them', async () => {
    const tooLong = await c.call('post', '/api/courses', alice, { name: 'x'.repeat(201), chapterIds: [] });
    expect([tooLong.status, tooLong.body.code]).toEqual([400, 'REQUEST_INVALID']);
    const desc = await c.call('post', '/api/courses', alice, {
      name: 'K',
      description: 'x'.repeat(2001),
      chapterIds: [],
    });
    expect(desc.status).toBe(400);
    const atLimit = await c.call('post', '/api/courses', alice, {
      name: 'x'.repeat(200),
      description: 'x'.repeat(2000),
      chapterIds: [],
    });
    expect(atLimit.status).toBe(201);
    const owners = Array.from({ length: 51 }, (_, i) => `u${i}`);
    const many = await c.call('put', `/api/courses/${atLimit.body.id}`, alice, {
      name: 'K',
      chapterIds: [],
      ownerIds: owners,
      version: 1,
    });
    expect([many.status, many.body.code]).toEqual([400, 'REQUEST_INVALID']);
    const longId = await c.call('put', `/api/courses/${atLimit.body.id}`, alice, {
      name: 'K',
      chapterIds: [],
      ownerIds: ['alice', 'x'.repeat(256)],
      version: 1,
    });
    expect(longId.status).toBe(400);
  });
});

describe('CRS-031: at most 200 courses per owner', () => {
  it('the 201st createCourse → 422 COURSE_LIMIT_REACHED (params.maxCourses 200); deleting one frees a place', async () => {
    await courses().insertMany(Array.from({ length: MAX_COURSES_PER_OWNER }, (_, i) => seededCourse('alice', i)));
    const res = await c.call('post', '/api/courses', alice, { name: 'Další', chapterIds: [] });
    expect([res.status, res.body.code, res.body.params]).toEqual([
      422,
      'COURSE_LIMIT_REACHED',
      { maxCourses: MAX_COURSES_PER_OWNER },
    ]);
    const one = await courses().findOne({ ownerIds: 'alice' });
    expect((await c.call('delete', `/api/courses/${one!._id}`, alice)).status).toBe(204);
    expect((await c.call('post', '/api/courses', alice, { name: 'Další', chapterIds: [] })).status).toBe(201);
  });

  it('10 concurrent creations at 195 → exactly 5 succeed (the owner document serializes them)', async () => {
    await courses().insertMany(Array.from({ length: 195 }, (_, i) => seededCourse('alice', i)));
    const answers = await Promise.all(
      Array.from({ length: 10 }, (_, i) => c.call('post', '/api/courses', alice, { name: `N${i}`, chapterIds: [] })),
    );
    expect(answers.map((a) => a.status).sort()).toEqual([201, 201, 201, 201, 201, 422, 422, 422, 422, 422]);
    expect(await courses().countDocuments({ ownerIds: 'alice' })).toBe(MAX_COURSES_PER_OWNER);
  });

  it('a co-owner who already has 200 courses cannot be added (422 COURSE_LIMIT_REACHED)', async () => {
    await c.signIn(alice, dana);
    await courses().insertMany(Array.from({ length: MAX_COURSES_PER_OWNER }, (_, i) => seededCourse('dana', i)));
    const id = await c.course(alice, 'K', [], false);
    const res = await c.call('put', `/api/courses/${id}`, alice, {
      name: 'K',
      chapterIds: [],
      ownerIds: ['alice', 'dana'],
      version: 1,
    });
    expect([res.status, res.body.code]).toEqual([422, 'COURSE_LIMIT_REACHED']);
  });
});

// ------------------------------------------------------------------------------------------------- reading (D7)

describe('CRS-006, CRS-025: who sees a course and which of its chapters', () => {
  it('CRS-006: bart sees K only with the chapter he may read; erik (no access) 404; a draft course 404 for bart', async () => {
    const open = await c.chapter(alice, 'Otevřená', 'all');
    const closed = await c.chapter(alice, 'Zavřená');
    const id = await c.course(alice, 'K', [closed, open]);
    const res = await c.call('get', `/api/courses/${id}`, bart);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.chapterIds).toEqual([open]);
    expect(res.body.chapters).toEqual([
      // A student learns nothing about whose grants reach a chapter (CRS-038).
      { chapterId: open, name: 'Otevřená', state: 'published', accessible: true },
    ]);
    expectShape('course.yaml#/components/schemas/Course', res.body);
    const hidden = await c.course(alice, 'K2', [closed]);
    expect((await c.call('get', `/api/courses/${hidden}`, erik)).status).toBe(404);
    const draft = await c.course(alice, 'K3', [open], false);
    const notFound = await c.call('get', `/api/courses/${draft}`, bart);
    expect([notFound.status, notFound.body.code]).toEqual([404, 'NOT_FOUND']);
    expect((await c.call('get', '/api/courses/000000000000000000000000', bart)).status).toBe(404);
  });

  it('CRS-025 (Q10 A): alice sees dana’s draft course with every chapter; nobody’s grant but an admin’s reaches a foreign one', async () => {
    const mine = await c.chapter(dana, 'Danina');
    const foreign = await c.chapter(alice, 'Alicina', 'draft');
    const id = await c.course(dana, 'Danin kurz', [mine], false);
    // The admin may add any chapter (CRS-036); dana could not.
    const put = await c.call('put', `/api/courses/${id}`, carol, {
      name: 'Danin kurz',
      chapterIds: [mine, foreign],
      version: 1,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const res = await c.call('get', `/api/courses/${id}`, alice);
    expect(res.status).toBe(200);
    expect(res.body.chapters).toEqual([
      { chapterId: mine, name: 'Danina', state: 'published', accessible: true, grantingOwnerIds: ['dana'] },
      { chapterId: foreign, name: 'Alicina', state: 'draft', accessible: true, grantingOwnerIds: [] },
    ]);
    expect((await c.call('get', `/api/courses/${id}`, carol)).status).toBe(200);
  });
});

describe('CRS-033 (#431): the owners’ names for those who manage the owners (course.manage-owners)', () => {
  it('alice (owner) and carol (admin) get owners [{id, name}] in ownerIds order on getCourse and the writes', async () => {
    await c.signIn(alice, dana, carol);
    const created = await c.call('post', '/api/courses', alice, { name: 'K', chapterIds: [] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.owners).toEqual([{ id: 'alice', name: 'Alice Nováková' }]);
    expectShape('course.yaml#/components/schemas/Course', created.body);
    const id = created.body.id as string;
    // The answer of the save that adds dana names her: the editor never has to know her from its own picker.
    const put = await c.call('put', `/api/courses/${id}`, alice, {
      name: 'K',
      chapterIds: [],
      ownerIds: ['dana', 'alice'],
      version: 1,
    });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.owners).toEqual([
      { id: 'dana', name: 'Dana Učitelka' },
      { id: 'alice', name: 'Alice Nováková' },
    ]);
    expectShape('course.yaml#/components/schemas/Course', put.body);
    for (const who of [alice, dana, carol]) {
      const get = await c.call('get', `/api/courses/${id}`, who);
      expect(get.status, JSON.stringify(get.body)).toBe(200);
      expect(get.body.owners).toEqual([
        { id: 'dana', name: 'Dana Učitelka' },
        { id: 'alice', name: 'Alice Nováková' },
      ]);
      expectShape('course.yaml#/components/schemas/Course', get.body);
    }
    const admin = await c.call('put', `/api/courses/${id}`, carol, { name: 'K2', chapterIds: [], version: 2 });
    expect([admin.status, admin.body.owners?.length]).toEqual([200, 2]);
    // alice hands the course to dana: decided on the course as written, so her answer no longer names the owners.
    const leave = await c.call('put', `/api/courses/${id}`, alice, {
      name: 'K2',
      chapterIds: [],
      ownerIds: ['dana'],
      version: 3,
    });
    expect([leave.status, leave.body.ownerIds]).toEqual([200, ['dana']]);
    expect(leave.body).not.toHaveProperty('owners');
  });

  it('a teacher who is not an owner, a student and every listCourses element get no owners (only ids, as before)', async () => {
    await c.signIn(alice, dana, bart);
    const open = await c.chapter(alice, 'Otevřená', 'all');
    const id = await c.course(alice, 'K', [open]);
    const foreign = await c.call('get', `/api/courses/${id}`, dana);
    expect(foreign.status).toBe(200);
    expect(foreign.body).not.toHaveProperty('owners');
    expect(foreign.body.ownerIds).toEqual(['alice']);
    const student = await c.call('get', `/api/courses/${id}`, bart);
    expect(student.status).toBe(200);
    expect(student.body).not.toHaveProperty('owners');
    for (const who of [alice, dana, carol, bart]) {
      const list = await c.call('get', '/api/courses', who);
      expect(list.status).toBe(200);
      expect(list.body.elements.length).toBeGreaterThan(0);
      for (const e of list.body.elements as Record<string, unknown>[]) expect(e).not.toHaveProperty('owners');
    }
  });

  it('an owner who never signed in or was erased (#110) is listed with name null, never dropped', async () => {
    await c.signIn(alice);
    const id = await c.course(alice, 'K', [], false);
    // No write of the API adds an unknown owner (OWNER_NOT_TEACHER); erasure removes a known one from `users`.
    await courses().updateOne({ _id: id }, { $set: { ownerIds: ['alice', 'ghost'] } });
    const get = await c.call('get', `/api/courses/${id}`, alice);
    expect(get.status).toBe(200);
    expect(get.body.owners).toEqual([
      { id: 'alice', name: 'Alice Nováková' },
      { id: 'ghost', name: null },
    ]);
    expectShape('course.yaml#/components/schemas/Course', get.body);
  });
});

describe('CRS-030: Moje kurzy (listCourses visible, mine, chapterId)', () => {
  it('bart: visible=true → only published courses with a chapter he may read; erik → empty; total agrees', async () => {
    const open = await c.chapter(alice, 'Otevřená', 'all');
    const closed = await c.chapter(alice, 'Zavřená');
    const k = await c.course(alice, 'K', [closed, open]);
    await c.course(alice, 'K2 koncept', [open], false);
    await c.course(alice, 'K3 zavřený', [closed]);
    const mine = await c.call('get', '/api/courses?visible=true', bart);
    expect(mine.status).toBe(200);
    expect([mine.body.total, mine.body.elements.map((e: { id: string }) => e.id)]).toEqual([1, [k]]);
    expect(mine.body.elements[0].chapterIds).toEqual([open]);
    expectShape('course.yaml#/components/schemas/CoursePage', mine.body);
    // Without `visible` a student gets the same (the matrix filter is the same condition).
    expect((await c.call('get', '/api/courses', bart)).body.total).toBe(1);
    const none = await c.call('get', '/api/courses?visible=true', erik);
    // erik is signed in too: the "all" grant of `open` applies to him as well, so he sees K; take the grant away.
    expect(none.body.total).toBe(1);
    const grants = await c.call('get', `/api/chapters/${open}/access-grants`, alice);
    for (const g of grants.body as { id: string }[])
      await c.call('delete', `/api/chapters/${open}/access-grants/${g.id}`, alice);
    const empty = await c.call('get', '/api/courses?visible=true', erik);
    expect([empty.body.total, empty.body.elements]).toEqual([0, []]);
  });

  it('a teacher sees all courses (drafts of others too); visible=true leaves the drafts out; mine=true her own', async () => {
    const open = await c.chapter(alice, 'Otevřená', 'all');
    const a = await c.course(alice, 'A kurz', [open]);
    await c.share(open, alice, 'dana'); // dana may put alice's chapter into her course (CRS-036)
    const d = await c.course(dana, 'D koncept', [open], false); // a readable chapter, but a draft
    const all = await c.call('get', '/api/courses', alice);
    expect(all.body.elements.map((e: { id: string }) => e.id)).toEqual([a, d]);
    expect(
      (await c.call('get', '/api/courses?visible=true', alice)).body.elements.map((e: { id: string }) => e.id),
    ).toEqual([a]);
    expect(
      (await c.call('get', '/api/courses?mine=true', dana)).body.elements.map((e: { id: string }) => e.id),
    ).toEqual([d]);
    expect((await c.call('get', '/api/courses?mine=true', bart)).body.total).toBe(0);
    const byChapter = await c.call('get', `/api/courses?chapterId=${open}`, bart);
    expect(byChapter.body.elements.map((e: { id: string }) => e.id)).toEqual([a]);
    // MINOR-3: a chapter bart cannot read does not narrow the list (nothing tells him which course holds it).
    const closed = await c.chapter(alice, 'Zavřená');
    await c.call('put', `/api/courses/${a}`, alice, { name: 'A kurz', chapterIds: [open, closed], version: 2 });
    const probe = await c.call('get', `/api/courses?chapterId=${closed}`, bart);
    expect([probe.status, probe.body.total, probe.body.elements]).toEqual([200, 0, []]);
    expect(
      (await c.call('get', `/api/courses?chapterId=${closed}`, alice)).body.elements.map((e: { id: string }) => e.id),
    ).toEqual([a]);
    const sorted = await c.call('get', '/api/courses?sortBy=name&sortDir=desc&size=1&page=1', carol);
    expect([sorted.body.total, sorted.body.page, sorted.body.elements.map((e: { id: string }) => e.id)]).toEqual([
      2,
      1,
      [a],
    ]);
    expect((await c.call('get', '/api/courses?visible=yes', alice)).status).toBe(400);
    expect((await c.call('get', '/api/courses?name=a%00b', alice)).status).toBe(400);
  });
});

describe('#449: the course listing filters (searchText, state, sort, paging)', () => {
  const ids = async (query: string, who: Who) => {
    const res = await c.call('get', `/api/courses?${query}`, who);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.elements.map((e: { id: string }) => e.id) as string[];
  };
  const totalOf = async (query: string, who: Who) => (await c.call('get', `/api/courses?${query}`, who)).body.total;

  it('searchText: part of the name, without case or diacritics, literally (no regex), ANDed with name', async () => {
    const open = await c.chapter(alice, 'Otevřená', 'all');
    const brain = await c.course(alice, 'Mozek a mícha', [open]);
    const skull = await c.course(alice, 'Lebka (a.k.a. cranium)', [open]);
    expect(await ids('searchText=MOZEK', alice)).toEqual([brain]);
    expect(await ids('searchText=micha', alice)).toEqual([brain]);
    expect(await ids('searchText=%20%20lebka%20', alice)).toEqual([skull]);
    // Regex metacharacters match themselves (SRC-002): `.` is not "any character", `(a+)+$` cannot backtrack.
    expect(await ids('searchText=a.k.a.', alice)).toEqual([skull]);
    expect(await ids('searchText=a.k.x', alice)).toEqual([]);
    expect(await ids('searchText=.*', alice)).toEqual([]);
    expect(await ids(`searchText=${encodeURIComponent('(a+)+$')}`, alice)).toEqual([]);
    expect(await ids(`searchText=${encodeURIComponent('{"$ne":null}')}`, alice)).toEqual([]);
    // Both given: both apply (as listChapters).
    expect(await ids('searchText=mozek&name=lebka', alice)).toEqual([]);
  });

  it('#733: name and searchText without diacritics, any case and spacing, literally', async () => {
    const open = await c.chapter(alice, 'Otevřená', 'all');
    const found = await c.course(alice, SEARCHED_NAME, [open]);
    const other = await c.course(alice, 'Pánev', [open]);
    for (const param of ['name', 'searchText']) {
      for (const q of HITS) expect(await ids(`${param}=${encodeURIComponent(q)}`, alice), q).toEqual([found]);
      for (const q of MISSES) expect(await ids(`${param}=${encodeURIComponent(q)}`, alice), q).toEqual([]);
      for (const q of EMPTY_AFTER_FOLDING)
        expect((await ids(`${param}=${encodeURIComponent(q)}`, alice)).sort(), q).toEqual([found, other].sort());
    }
  });

  it('sortBy=creatorName orders the authors without regard to diacritics and case', async () => {
    for (const [i, name] of AUTHORS.entries()) {
      const author = c.bearer(`autor-${i}`, ['teacher'], { name });
      await c.signIn(author);
      await c.course(author, 'Kurz', [], false);
    }
    for (const sortDir of ['asc', 'desc']) {
      const res = await c.call('get', `/api/courses?sortBy=creatorName&sortDir=${sortDir}`, alice);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('creatorNameKey');
      const names = (res.body.elements as { creatorName: string }[]).map((e) => e.creatorName);
      expect(sortDir === 'asc' ? names : names.reverse()).toEqual(AUTHORS_ASCENDING);
    }
  });

  it('searchText and state: limits and bad values are 400 REQUEST_INVALID naming the parameter', async () => {
    const bad = async (query: string) => {
      const res = await c.call('get', `/api/courses?${query}`, alice);
      return [res.status, res.body.code, res.body.errors?.[0]?.parameter, res.body.errors?.[0]?.code];
    };
    expect((await c.call('get', `/api/courses?searchText=${'a'.repeat(200)}`, alice)).status).toBe(200);
    expect(await bad(`searchText=${'a'.repeat(201)}`)).toEqual([400, 'REQUEST_INVALID', 'searchText', 'TOO_BIG']);
    expect(await bad('searchText=a%00b')).toEqual([400, 'REQUEST_INVALID', 'searchText', 'INVALID_FORMAT']);
    expect(await bad('state=archived')).toEqual([400, 'REQUEST_INVALID', 'state', 'INVALID_VALUE']);
    expect(await bad('sortBy=state')).toEqual([400, 'REQUEST_INVALID', 'sortBy', 'INVALID_VALUE']);
    expect(await bad('sortDir=up')).toEqual([400, 'REQUEST_INVALID', 'sortDir', 'INVALID_VALUE']);
    expect(await bad('size=101')).toEqual([400, 'REQUEST_INVALID', 'size', 'TOO_BIG']);
    expect(await bad('size=0')).toEqual([400, 'REQUEST_INVALID', 'size', 'TOO_SMALL']);
    expect(await bad('page=-1')).toEqual([400, 'REQUEST_INVALID', 'page', 'TOO_SMALL']);
    expect(await bad('page=1000001')).toEqual([400, 'REQUEST_INVALID', 'page', 'TOO_BIG']);
  });

  it('state: a teacher and the admin narrow to drafts or published; with mine=true her own drafts', async () => {
    const open = await c.chapter(alice, 'Otevřená', 'all');
    const aPub = await c.course(alice, 'A publikovaný', [open]);
    const aDraft = await c.course(alice, 'B koncept', [open], false);
    await c.signIn(dana);
    await c.share(open, alice, 'dana');
    const dDraft = await c.course(dana, 'C koncept', [open], false);
    expect(await ids('state=draft', alice)).toEqual([aDraft, dDraft]);
    expect(await ids('state=published', alice)).toEqual([aPub]);
    expect(await ids('state=draft&mine=true', alice)).toEqual([aDraft]);
    expect(await ids('state=draft', carol)).toEqual([aDraft, dDraft]);
    expect(await totalOf('state=draft', carol)).toBe(2);
  });

  it('a student never reaches a draft or an unreadable course through state, searchText or sort', async () => {
    const open = await c.chapter(alice, 'Otevřená', 'all');
    const closed = await c.chapter(alice, 'Zavřená');
    const visible = await c.course(alice, 'Mozek viditelný', [open]);
    await c.course(alice, 'Mozek koncept', [open], false);
    await c.course(alice, 'Mozek zavřený', [closed]);
    for (const base of ['visible=true&', '']) {
      expect(await ids(`${base}searchText=mozek`, bart)).toEqual([visible]);
      expect(await ids(`${base}searchText=koncept`, bart)).toEqual([]);
      expect(await ids(`${base}searchText=zavreny`, bart)).toEqual([]);
      // `total` counts the same filter: a hidden course's name is no existence oracle.
      expect(await totalOf(`${base}searchText=koncept`, bart)).toBe(0);
      expect(await totalOf(`${base}searchText=zavreny`, bart)).toBe(0);
      expect(await totalOf(`${base}searchText=mozek`, bart)).toBe(1);
      expect([await ids(`${base}state=draft`, bart), await totalOf(`${base}state=draft`, bart)]).toEqual([[], 0]);
      expect(await ids(`${base}state=draft&searchText=koncept`, bart)).toEqual([]);
      expect(await ids(`${base}state=published`, bart)).toEqual([visible]);
      for (const sortBy of ['name', 'created', 'updated'])
        expect(await ids(`${base}sortBy=${sortBy}&sortDir=desc&size=100`, bart)).toEqual([visible]);
      // `mine` narrows only: a student owns nothing.
      expect(await totalOf(`${base}mine=true&state=draft`, bart)).toBe(0);
    }
  });

  it('sort by name, newest (created desc) and last updated (updated desc); ties by id; paging keeps total', async () => {
    const open = await c.chapter(alice, 'Otevřená', 'all');
    const a = await c.course(alice, 'Anatomie', [open]);
    const b = await c.course(alice, 'Biologie', [open]);
    const z = await c.course(alice, 'Zoologie', [open]);
    const day = (d: number) => new Date(Date.UTC(2026, 11, d));
    await courses().updateOne({ _id: a }, { $set: { created: day(3), updated: day(4) } });
    await courses().updateOne({ _id: b }, { $set: { created: day(1), updated: day(9) } });
    await courses().updateOne({ _id: z }, { $set: { created: day(2), updated: day(2) } });
    expect(await ids('sortBy=name&sortDir=asc', alice)).toEqual([a, b, z]);
    expect(await ids('sortBy=created&sortDir=desc', alice)).toEqual([a, z, b]);
    expect(await ids('sortBy=updated&sortDir=desc', alice)).toEqual([b, a, z]);
    // The default is by name, ascending (as listChapters).
    expect(await ids('', alice)).toEqual([a, b, z]);
    // The student's list sorts the same way.
    expect(await ids('visible=true&sortBy=updated&sortDir=desc', bart)).toEqual([b, a, z]);
    const second = await c.call('get', '/api/courses?sortBy=name&sortDir=asc&size=2&page=1', alice);
    expect([second.body.total, second.body.page, second.body.elements.map((e: { id: string }) => e.id)]).toEqual([
      3,
      1,
      [z],
    ]);
    const past = await c.call('get', '/api/courses?size=2&page=5', bart);
    expect([past.status, past.body.total, past.body.elements]).toEqual([200, 3, []]);
  });
});

// -------------------------------------------------------------------------------------------- delete and grants

describe('deleteCourse and course grants as resources', () => {
  it('deleteCourse: alice 204 (audited), then 404; dana on alice’s course 403; bart 403 ROLE_REQUIRED', async () => {
    const id = await c.course(alice, 'K', []);
    const danas = await c.call('delete', `/api/courses/${id}`, dana);
    expect([danas.status, danas.body.code]).toEqual([403, 'NOT_PERMITTED']);
    const barts = await c.call('delete', `/api/courses/${id}`, bart);
    expect([barts.status, barts.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    expect((await c.call('delete', `/api/courses/${id}`, alice)).status).toBe(204);
    expect((await c.call('get', `/api/courses/${id}`, alice)).status).toBe(404);
    expect(auditLines().map((l) => l['event.action'])).toContain('course.delete');
  });

  it('createCourseAccessGrant: 201 with Location, listed; createdByAdmin only for carol; delete → 204, then 404', async () => {
    await c.signIn(alice, bart);
    const id = await c.course(alice, 'K', []);
    const res = await c.call('post', `/api/courses/${id}/access-grants`, alice, {
      target: { type: 'user', userId: 'bart' },
      validFrom: '2026-12-01T00:00:00Z',
      validTo: '2027-01-31T00:00:00Z',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.headers['location']).toBe(`/api/courses/${id}/access-grants/${res.body.id}`);
    expect(res.body).toMatchObject({ courseId: id, creatorId: 'alice', createdByAdmin: false });
    expectShape('course.yaml#/components/schemas/CourseAccessGrant', res.body);
    const admin = await c.call('post', `/api/courses/${id}/access-grants`, carol, {
      target: { type: 'all-authenticated' },
    });
    expect([admin.status, admin.body.createdByAdmin]).toEqual([201, true]);
    const list = await c.call('get', `/api/courses/${id}/access-grants`, alice);
    expect(list.body.map((g: { id: string }) => g.id)).toEqual([res.body.id, admin.body.id]);
    expect((await c.call('delete', `/api/courses/${id}/access-grants/${res.body.id}`, alice)).status).toBe(204);
    expect((await c.call('delete', `/api/courses/${id}/access-grants/${res.body.id}`, alice)).status).toBe(404);
    expect(auditLines().map((l) => l['event.action'])).toEqual(
      expect.arrayContaining(['course.grant', 'course.revoke']),
    );
  });

  it('a grant’s target: dana’s group → 422 GROUP_NOT_FOUND (CRS-019); user without userId; validTo ≤ validFrom', async () => {
    const id = await c.course(alice, 'K', []);
    const danasGroup = await c.group(dana, []);
    const res = await c.call('post', `/api/courses/${id}/access-grants`, alice, {
      target: { type: 'group', groupId: danasGroup },
    });
    expect([res.status, res.body.errors]).toEqual([422, [{ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' }]]);
    const noUser = await c.call('post', `/api/courses/${id}/access-grants`, alice, { target: { type: 'user' } });
    expect(noUser.body.errors).toEqual([{ pointer: '/target/userId', code: 'ACCESS_TARGET_USER_REQUIRED' }]);
    const interval = await c.call('post', `/api/courses/${id}/access-grants`, alice, {
      target: { type: 'all-authenticated' },
      validFrom: '2027-01-02T00:00:00Z',
      validTo: '2027-01-01T00:00:00Z',
    });
    expect(interval.body.errors).toEqual([{ pointer: '/validTo', code: 'ACCESS_GRANT_INTERVAL_INVALID' }]);
    // carol (admin) may grant any group (CRS-019).
    expect(
      (
        await c.call('post', `/api/courses/${id}/access-grants`, carol, {
          target: { type: 'group', groupId: danasGroup },
        })
      ).status,
    ).toBe(201);
    // Deleting the group removes the course grant to it.
    expect((await c.call('delete', `/api/groups/${danasGroup}`, dana)).status).toBe(204);
    expect((await courses().findOne({ _id: id }))?.accessGrants).toEqual([]);
  });

  it('a course grant changes the revision (event order), never the version (an open editor does not conflict)', async () => {
    const id = await c.course(alice, 'K', [], false);
    await c.grant(id, alice, { type: 'all-authenticated' });
    const doc = await courses().findOne({ _id: id });
    expect([doc?.version, doc?.revision]).toEqual([1, 2]);
    expect((await c.call('put', `/api/courses/${id}`, alice, { name: 'K', chapterIds: [], version: 1 })).status).toBe(
      200,
    );
  });
});

// --------------------------------------------------------------------------------------- public API for PV-5

describe('CoursesPublicApi for the result filters (PV-5, CRS-032, R87)', () => {
  it('studentScopeOfCourse: users of user grants + current members of group grants; all-authenticated flagged', async () => {
    await c.signIn(alice, bart, erik);
    const g = await c.group(alice, ['bart']);
    const id = await c.course(alice, 'K', []);
    await c.grant(id, alice, { type: 'group', groupId: g });
    await c.grant(id, alice, { type: 'user', userId: 'erik' });
    const api = h.app.get(CoursesPublicApi);
    expect(await api.studentScopeOfCourse(id)).toEqual({ allAuthenticated: false, userIds: ['bart', 'erik'] });
    expect((await c.call('delete', `/api/groups/${g}/members/bart`, alice)).status).toBe(204);
    expect(await api.studentScopeOfCourse(id)).toEqual({ allAuthenticated: false, userIds: ['erik'] });
    await c.grant(id, alice, { type: 'all-authenticated' });
    expect((await api.studentScopeOfCourse(id))?.allAuthenticated).toBe(true);
    expect(await api.studentScopeOfCourse('000000000000000000000000')).toBeNull();
  });

  it('memberIdsOf: own group for alice, any for carol; dana’s group for alice null (Q14 B → 404 there)', async () => {
    await c.signIn(alice, bart);
    const own = await c.group(alice, ['bart']);
    const foreign = await c.group(dana, []);
    const api = h.app.get(CoursesPublicApi);
    const principal = (sub: string, roles: ('student' | 'teacher' | 'admin')[]) => ({ sub, roles: new Set(roles) });
    expect(await api.memberIdsOf(own, principal('alice', ['teacher']))).toEqual(['bart']);
    expect(await api.memberIdsOf(foreign, principal('alice', ['teacher']))).toBeNull();
    expect(await api.memberIdsOf(foreign, principal('carol', ['admin']))).toEqual([]);
    expect(await api.memberIdsOf('000000000000000000000000', principal('carol', ['admin']))).toBeNull();
  });

  it('groupOwnerOf / courseOwnersOf: the facts group-owner and course-owner of the result filters; null = none', async () => {
    await c.signIn(alice, bart);
    const g = await c.group(dana, []);
    const id = await c.course(alice, 'K', []);
    const api = h.app.get(CoursesPublicApi);
    expect(await api.groupOwnerOf(g)).toBe('dana');
    expect(await api.groupOwnerOf('000000000000000000000000')).toBeNull();
    expect(await api.courseOwnersOf(id)).toEqual(['alice']);
    expect(await api.courseOwnersOf('000000000000000000000000')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------- matrix (generated)

const COURSE_OPS = [
  'listCourses',
  'createCourse',
  'getCourse',
  'updateCourse',
  'deleteCourse',
  'listCourseAccessGrants',
  'createCourseAccessGrant',
  'deleteCourseAccessGrant',
  'getCourseImpact',
];
const cases = COURSE_OPS.flatMap((op) => cellCases(matrix, op));
const FIXED_COURSE = '0000000000000000000000c1';
const FIXED_GRANT = '0000000000000000000000d1';

/**
 * Seeds course c1 with the case's facts: course-owner (the caller among the owners), published (state), course-visible
 * (a published chapter with an "all signed-in" grant in the course, readable by everyone; else none).
 */
async function seedCase(cs: CellCase, sub: string): Promise<void> {
  const conditions = cs.resource(sub).conditions ?? {};
  const visible = conditions['course-visible'] !== false;
  const chapterIds = visible ? [await c.chapter(alice, 'Kapitola', 'all')] : [];
  const now = new Date();
  await courses().insertOne({
    _id: FIXED_COURSE,
    name: 'Kurz',
    nameKey: 'kurz',
    description: null,
    state: conditions['published'] === false ? 'draft' : 'published',
    ownerIds: conditions['course-owner'] === true ? [sub] : ['someone-else'],
    chapterIds,
    accessGrants: [
      {
        id: FIXED_GRANT,
        target: { type: 'all-authenticated' },
        validFrom: null,
        validTo: null,
        creatorId: 'someone-else',
        createdByAdmin: false,
        created: now,
      },
    ],
    creatorId: 'someone-else',
    creatorName: null,
    creatorNameKey: '',
    created: now,
    updated: now,
    version: 1,
    revision: 2,
  });
}

async function callCase(cs: CellCase) {
  const sub = `${cs.role}-sub`;
  await seedCase(cs, sub);
  const who = c.bearer(sub, [cs.role]);
  const base = `/api/courses/${FIXED_COURSE}`;
  const before = await courses().findOne({ _id: FIXED_COURSE });
  const res = await (() => {
    switch (cs.operationId) {
      case 'listCourses':
        return c.call('get', '/api/courses', who);
      case 'createCourse':
        return c.call('post', '/api/courses', who, { name: 'Nový', chapterIds: [] });
      case 'getCourse':
        return c.call('get', base, who);
      case 'updateCourse':
        return c.call('put', base, who, { name: 'Přejmenovaný', chapterIds: before!.chapterIds, version: 1 });
      case 'deleteCourse':
        return c.call('delete', base, who);
      case 'listCourseAccessGrants':
        return c.call('get', `${base}/access-grants`, who);
      case 'createCourseAccessGrant':
        return c.call('post', `${base}/access-grants`, who, { target: { type: 'all-authenticated' } });
      case 'deleteCourseAccessGrant':
        return c.call('delete', `${base}/access-grants/${FIXED_GRANT}`, who);
      case 'getCourseImpact':
        return c.call('get', `${base}/impact`, who);
      default:
        throw new Error(`no call for ${cs.operationId}`);
    }
  })();
  return { before, res };
}

describe('courses: every matrix cell over HTTP (generated)', () => {
  it.each(cases.filter((x) => x.shadowedBy === undefined).map((x) => [x.name, x] as const))('%s', async (_, cs) => {
    const { before, res } = await callCase(cs);
    if (cs.operationId === 'listCourses') {
      expect(res.status).toBe(200);
      const ids = (res.body.elements as { id: string }[]).map((e) => e.id);
      expect(ids.includes(FIXED_COURSE)).toBe(cs.expected.allowed);
      expect(res.body.total).toBe(cs.expected.allowed ? 1 : 0);
      return;
    }
    if (cs.expected.allowed) {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      return;
    }
    const gate = requiredRoles(matrix, cs.operationId);
    const code = gate.length > 0 && !gate.includes(cs.role) ? 'ROLE_REQUIRED' : undefined;
    expect([res.status, res.body.code]).toEqual([
      cs.expected.status,
      code ?? (cs.expected.status === 404 ? 'NOT_FOUND' : 'NOT_PERMITTED'),
    ]);
    // A refused call changes nothing (AUTH-011).
    expect(await courses().findOne({ _id: FIXED_COURSE })).toEqual(before);
  });

  it.each(
    cases.filter((x) => x.shadowedBy !== undefined).map((x) => [`${x.name} → allowed by ${x.shadowedBy}`, x] as const),
  )('%s', async (_, cs) => {
    const { res } = await callCase(cs);
    if (cs.operationId === 'listCourses') {
      expect((res.body.elements as { id: string }[]).map((e) => e.id)).toContain(FIXED_COURSE);
    } else {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    }
  });

  it('covers every cell of course.* (manage-owners through updateCourse)', () => {
    const covered = new Set(cases.map((x) => `${x.action}/${x.role}`));
    const actions = [...matrix.actions.keys()].filter((a) => a.startsWith('course.'));
    expect(actions.length).toBe(9);
    for (const a of actions)
      for (const role of ['student', 'teacher', 'admin'] as const)
        expect(covered, `${a}/${role}`).toContain(`${a}/${role}`);
  });

  it('anonymous → 401 on every course route', async () => {
    for (const [method, url] of [
      ['get', '/api/courses'],
      ['post', '/api/courses'],
      ['get', `/api/courses/${FIXED_COURSE}`],
      ['get', `/api/courses/${FIXED_COURSE}/access-grants`],
      ['get', `/api/courses/${FIXED_COURSE}/impact`],
    ] as const) {
      expect((await c.http()[method](url)).status).toBe(401);
    }
  });

  it('every operation of course.yaml that is not planned has a route here or in groups (enrollments stay planned)', () => {
    const contract = parse(fs.readFileSync(path.join(repoRoot, 'docs/api/course.yaml'), 'utf8')) as {
      paths: Record<string, Record<string, { operationId?: string; 'x-mish-status'?: string }>>;
    };
    const ops = Object.values(contract.paths).flatMap((p) => Object.values(p));
    const served = ops.filter((o) => o['x-mish-status'] !== 'planned').map((o) => o.operationId ?? '');
    expect(served.filter((id) => id.includes('Course')).sort()).toEqual([...COURSE_OPS].sort());
    const planned = ops.filter((o) => o['x-mish-status'] === 'planned').map((o) => o.operationId);
    expect(planned.sort()).toEqual(['createEnrollment', 'deleteEnrollment', 'listEnrollments', 'listMyEnrollments']);
  });
});

// --------------------------------------------------------------------------------------- personas (student … carol)

describe('courses: persona table on alice’s published course with her chapter (student bart, alice, dana, carol)', () => {
  type Op = { name: string; run: (who: Who, course: string, grant: string, chapter: string) => Promise<number> };
  const ops: Op[] = [
    { name: 'getCourse', run: async (w, k) => (await c.call('get', `/api/courses/${k}`, w)).status },
    {
      name: 'updateCourse',
      run: async (w, k, _g, ch) =>
        (await c.call('put', `/api/courses/${k}`, w, { name: 'X', chapterIds: [ch], version: 2 })).status,
    },
    {
      name: 'updateCourse ownerIds',
      run: async (w, k, _g, ch) =>
        (
          await c.call('put', `/api/courses/${k}`, w, {
            name: 'X',
            chapterIds: [ch],
            ownerIds: ['alice', 'dana'],
            version: 2,
          })
        ).status,
    },
    {
      name: 'listCourseAccessGrants',
      run: async (w, k) => (await c.call('get', `/api/courses/${k}/access-grants`, w)).status,
    },
    {
      name: 'createCourseAccessGrant',
      run: async (w, k) =>
        (await c.call('post', `/api/courses/${k}/access-grants`, w, { target: { type: 'all-authenticated' } })).status,
    },
    {
      name: 'deleteCourseAccessGrant',
      run: async (w, k, g) => (await c.call('delete', `/api/courses/${k}/access-grants/${g}`, w)).status,
    },
    { name: 'getCourseImpact', run: async (w, k) => (await c.call('get', `/api/courses/${k}/impact`, w)).status },
    { name: 'deleteCourse', run: async (w, k) => (await c.call('delete', `/api/courses/${k}`, w)).status },
  ];
  // bart has no access to the chapter (no grant): the course is hidden from him (D7).
  const expected: Record<string, Record<string, number>> = {
    bart: {
      getCourse: 404,
      updateCourse: 403,
      'updateCourse ownerIds': 403,
      listCourseAccessGrants: 403,
      createCourseAccessGrant: 403,
      deleteCourseAccessGrant: 403,
      getCourseImpact: 403,
      deleteCourse: 403,
    },
    alice: {
      getCourse: 200,
      updateCourse: 200,
      'updateCourse ownerIds': 200,
      listCourseAccessGrants: 200,
      createCourseAccessGrant: 201,
      deleteCourseAccessGrant: 204,
      getCourseImpact: 200,
      deleteCourse: 204,
    },
    dana: {
      getCourse: 200,
      updateCourse: 403,
      'updateCourse ownerIds': 403,
      listCourseAccessGrants: 403,
      createCourseAccessGrant: 403,
      deleteCourseAccessGrant: 403,
      getCourseImpact: 403,
      deleteCourse: 403,
    },
    carol: {
      getCourse: 200,
      updateCourse: 200,
      'updateCourse ownerIds': 200,
      listCourseAccessGrants: 200,
      createCourseAccessGrant: 201,
      deleteCourseAccessGrant: 204,
      getCourseImpact: 200,
      deleteCourse: 204,
    },
  };
  for (const persona of ['bart', 'alice', 'dana', 'carol'] as const) {
    for (const op of ops) {
      it(`${persona} → ${op.name} = ${expected[persona]![op.name]}`, async () => {
        await c.signIn(alice, dana);
        const chapter = await c.chapter(alice, 'A');
        const course = await c.course(alice, 'K', [chapter]);
        const grantId = await c.grant(course, alice, { type: 'user', userId: 'erik' });
        const status = await op.run(c.personas[persona], course, grantId, chapter);
        expect(status).toBe(expected[persona]![op.name]);
      });
    }
  }
});

// ---------------------------------------------------------------------------------------------------- migration

describe('index migration of courses (PV-3)', () => {
  it('creates the course, chapter and projection indexes, and a second run applies nothing', async () => {
    const db = await testDatabase(inject('mongoUrl'));
    try {
      const applied = await runMigrations({ url: db.url });
      expect(applied).toContain('20261214000000-courses-indexes.cjs');
      expect(applied).toContain('20261221000000-courses-list-indexes.cjs');
      expect((await db.db.collection(COURSES_COLLECTION).indexes()).map((i) => i.name)).toEqual(
        expect.arrayContaining([
          'ownerIds_nameKey',
          'nameKey',
          'state_chapterIds',
          'chapterIds',
          'accessGrants_groupId',
        ]),
      );
      // #449: the listing's filters and sorts (state, created, updated; all and a teacher's own).
      expect((await db.db.collection(COURSES_COLLECTION).indexes()).map((i) => i.name)).toEqual(
        expect.arrayContaining(['state_nameKey', 'created', 'updated', 'ownerIds_created', 'ownerIds_updated']),
      );
      expect((await db.db.collection('chapters').indexes()).map((i) => i.name)).toContain('accessGrants_courseId');
      const projection = await db.db.collection('chapters_courses').indexes();
      expect(projection.find((i) => i.name === 'expiresAt_ttl')).toMatchObject({ expireAfterSeconds: 0 });
      expect(await runMigrations({ url: db.url })).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
