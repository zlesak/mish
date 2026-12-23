// PV-5 (#229, ADR 0009 R87, ASM-067, AN-064, CRS-032): results and the quiz overview narrowed to a group or a course.
// Check order: the existing results permission (guard: `quiz-owner` / admin) → `result.filter-group(-others)` /
// `result.filter-course` (matrix, on the group's / course's owner) → the current members / the course's students from
// CoursesPublicApi → the query. The real `courses` module behind CoursesPublicApi; groups and courses seeded in Mongo.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { decide, OUTBOX_COLLECTION, type AuditLog, type Principal } from '@mish/service-kit';
import type { CoursesPublicApi } from '../../../src/modules/courses';
import {
  QUIZ_OWNERS_COLLECTION,
  RESULTS_COLLECTION,
  type ResultDocument,
} from '../../../src/modules/assessment/attempt';
import { expectProblem, expectShape, matrix, startHarness, type Harness } from './harness.fixture';
import { FILTER_COURSE_ACTIONS, FILTER_GROUP_ACTIONS, ResultScope } from '../../../src/modules/assessment/result-scope';

const GROUPS = 'courses_groups';
const COURSES = 'courses_courses';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(async () => {
  await h.close();
});

const alice = () => h.auth('alice', ['teacher']);
const dana = () => h.auth('dana', ['teacher']);
const bart = () => h.auth('bart', ['student']);
const carol = () => h.auth('carol', ['admin']);
const results = () => h.t.db.collection<ResultDocument>(RESULTS_COLLECTION);

const get = async (url: string, who: () => Promise<Record<string, string>>) =>
  h
    .http()
    .get(url)
    .set(await who());
const users = (body: { elements: { userId: string }[] }) => [...new Set(body.elements.map((e) => e.userId))].sort();

async function group(id: string, ownerId: string, memberIds: string[]) {
  const now = new Date();
  await h.t.db.collection(GROUPS).insertOne({
    _id: id as never,
    name: id,
    nameKey: id,
    description: null,
    source: 'manual',
    ownerId,
    creatorId: ownerId,
    creatorName: null,
    created: now,
    updated: now,
    version: 1,
    memberIds,
    joinCode: null,
  });
}
type Target = { type: 'group'; groupId: string } | { type: 'user'; userId: string } | { type: 'all-authenticated' };
async function course(id: string, ownerIds: string[], targets: Target[]) {
  const now = new Date();
  await h.t.db.collection(COURSES).insertOne({
    _id: id as never,
    name: id,
    nameKey: id,
    description: null,
    state: 'published',
    ownerIds,
    chapterIds: [],
    accessGrants: targets.map((target, i) => ({
      id: `${id}-grant-${i}`,
      target,
      validFrom: null,
      validTo: null,
      creatorId: ownerIds[0],
      createdByAdmin: false,
      created: now,
    })),
    creatorId: ownerIds[0],
    creatorName: null,
    created: now,
    updated: now,
    version: 1,
    revision: 1,
  });
}

/** One SINGLE_CHOICE question, enough for the overview and the question analysis. */
const choice = (correct: boolean, pick: string) => ({
  questionId: 'qc',
  outcome: correct ? 'correct' : 'incorrect',
  points: correct ? 1 : 0,
  maxPoints: 1,
  question: { questionId: 'qc', number: 1, type: 'SINGLE_CHOICE', questionText: 'Text', points: 1, options: [] },
  answer: { type: 'SINGLE_CHOICE', itemId: pick },
  correctAnswer: { type: 'SINGLE_CHOICE', itemId: 'ok' },
});
let n = 0;
/** `learner` = the attempt's AN-012 mark (#383): false for a teacher's or an admin's trial. */
async function result(
  userId: string,
  percentage: number,
  quizId = 'quiz-1',
  correct = percentage >= 50,
  learner = true,
) {
  n += 1;
  await results().insertOne({
    _id: `res-${n}`,
    quizId,
    attemptId: `att-${n}`,
    attemptNumber: 1,
    userId,
    userName: null,
    name: 'Kvíz o mozku',
    chapterId: 'ch-1',
    chapterName: 'Mozek',
    completion: 'submitted',
    maxScore: 1,
    totalScore: correct ? 1 : 0,
    percentage,
    showCorrectAnswers: false,
    items: [choice(correct, correct ? 'ok' : `w${n % 2}`)],
    created: new Date(Date.UTC(2026, 0, 15, 10, 0, n)),
    learner,
  } as unknown as ResultDocument);
}
async function owner(quizId: string, ownerId: string) {
  await h.t.db
    .collection(QUIZ_OWNERS_COLLECTION)
    .insertOne({ _id: quizId as never, ownerId, version: 1, deleted: false });
}

let logMark = 0;
beforeEach(async () => {
  for (const c of [RESULTS_COLLECTION, QUIZ_OWNERS_COLLECTION, OUTBOX_COLLECTION, GROUPS, COURSES, 'kit_consumed'])
    await h.t.db.collection(c).deleteMany({});
  logMark = h.log.lines().length;
  await owner('quiz-1', 'alice');
  await owner('quiz-d', 'dana');
  // alice's groups: G-a (bart, bert), G-a2 (erik); dana's: G-d (bart, zoe).
  await group('G-a', 'alice', ['bart', 'bert']);
  await group('G-a2', 'alice', ['erik']);
  await group('G-d', 'dana', ['bart', 'zoe']);
  for (const [u, p] of [
    ['bart', 90],
    ['bert', 40],
    ['erik', 70],
    ['eva', 60],
    ['zoe', 20],
  ] as const)
    await result(u, p);
  await result('bart', 80, 'quiz-d');
});

const deniedAudit = () =>
  h.log
    .lines()
    .slice(logMark)
    .filter((l) => l['event.dataset'] === 'mish.audit' && l['event.outcome'] === 'denied')
    .map((l) => ({ action: l['event.action'], reason: l['mish.reason'], permissions: l['mish.permissions'] }));

// ------------------------------------------------------------------------------------------------------ by group

describe('result filter by group (R87, ASM-067, Q14 B)', () => {
  it('alice + her own group → only its current members, in the list and in the overview', async () => {
    const list = await get('/api/results?groupId=G-a', alice);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(users(list.body)).toEqual(['bart', 'bert']);
    expect(list.body.total).toBe(2);
    expectShape('QuickQuizResultPage', list.body);
    const overview = await get('/api/results/overview?quizId=quiz-1&groupId=G-a', alice);
    expect(overview.status).toBe(200);
    expect(overview.body).toMatchObject({ attemptCount: 2, studentCount: 2, averagePercentage: 65 });
    expectShape('QuizResultsOverview', overview.body);
    // CRS-016: the members now – bert leaves, erik joins.
    await h.t.db.collection(GROUPS).updateOne({ _id: 'G-a' as never }, { $set: { memberIds: ['bart', 'erik'] } });
    expect(users((await get('/api/results?groupId=G-a', alice)).body)).toEqual(['bart', 'erik']);
    expect((await get('/api/results/overview?quizId=quiz-1&groupId=G-a', alice)).body.averagePercentage).toBe(80);
  });

  it('#383: a staff member in the group (a trial of the quiz) is in the list but not in the overview or the analysis', async () => {
    await group('G-s', 'alice', ['bart', 'bert', 'tomas']);
    await result('tomas', 0, 'quiz-1', false, false);
    expect(users((await get('/api/results?groupId=G-s', alice)).body)).toEqual(['bart', 'bert', 'tomas']);
    const overview = (await get('/api/results/overview?quizId=quiz-1&groupId=G-s', alice)).body;
    expect(overview).toMatchObject({ attemptCount: 2, studentCount: 2, averagePercentage: 65 });
    expect(overview.questions[0]).toMatchObject({ questionId: 'qc', resultCount: 2, correctShare: 0.5 });
  });

  it('AN-064: the first-attempt shares of a narrowed overview are over the students of the group only', async () => {
    // bert's first attempt is wrong (40 %), the later one right: only the overview's own share counts it.
    await result('bert', 100);
    const overview = (await get('/api/results/overview?quizId=quiz-1&groupId=G-a', alice)).body;
    expect(overview.questions[0]).toMatchObject({
      resultCount: 3,
      firstCorrectShare: 0.5,
      firstUnansweredShare: 0,
      wrongAnswers: [],
      discrimination: null,
    });
    expect(overview.questions[0].correctShare).toBeCloseTo(2 / 3);
  });

  it('a group with no results of the quiz: an empty page and an overview with nothing in it (not an error)', async () => {
    await group('G-empty', 'alice', ['nobody']);
    const list = await get('/api/results?groupId=G-empty', alice);
    expect([list.status, list.body.total, list.body.elements]).toEqual([200, 0, []]);
    const overview = await get('/api/results/overview?quizId=quiz-1&groupId=G-empty', alice);
    expect(overview.status).toBe(200);
    expect(overview.body).toMatchObject({ attemptCount: 0, studentCount: 0, averagePercentage: null });
  });

  it('ASM-067: a truly empty member set ([]) narrows to nothing – list and overview – never to the whole quiz', async () => {
    await group('G-none', 'alice', []);
    await course('K-none', ['alice'], []);
    for (const q of ['groupId=G-none', 'courseId=K-none', 'groupId=G-a&courseId=K-none']) {
      const list = await get(`/api/results?quizId=quiz-1&${q}`, alice);
      expect([list.status, list.body.total], q).toEqual([200, 0]);
      const overview = await get(`/api/results/overview?quizId=quiz-1&${q}`, alice);
      expect(overview.status, q).toBe(200);
      expect(overview.body, q).toMatchObject({ attemptCount: 0, studentCount: 0, averagePercentage: null });
    }
  });

  it('alice + dana’s group → 404 (list and overview), like a group that does not exist; the refusal is audited', async () => {
    for (const url of ['/api/results?groupId=G-d', '/api/results/overview?quizId=quiz-1&groupId=G-d']) {
      const res = await get(url, alice);
      expect([res.status, res.body.code], url).toEqual([404, 'NOT_FOUND']);
      expectProblem(res.body);
      expect(JSON.stringify(res.body)).not.toMatch(/zoe|bart/);
      const missing = await get(url.replace('G-d', 'G-nobody'), alice);
      expect([missing.status, missing.body.code], url).toEqual([404, 'NOT_FOUND']);
    }
    expect(deniedAudit()).toContainEqual({
      action: 'listquizresults',
      reason: expect.stringMatching(/^NOT_FOUND/),
      permissions: ['result.filter-group', 'result.filter-group-others'],
    });
  });

  it('a group or course that does not exist: a plain 404 without an audit record (as GroupLoader, N1)', async () => {
    for (const q of ['groupId=G-nobody', 'courseId=K-nobody']) {
      const res = await get(`/api/results?${q}`, alice);
      expect([res.status, res.body.code], q).toEqual([404, 'NOT_FOUND']);
    }
    expect(deniedAudit()).toEqual([]);
  });

  it('carol (admin) + any group → its members; a group that does not exist → 404', async () => {
    expect(users((await get('/api/results?groupId=G-d', carol)).body)).toEqual(['bart', 'zoe']);
    const overview = await get('/api/results/overview?quizId=quiz-1&groupId=G-d', carol);
    expect(overview.body).toMatchObject({ attemptCount: 2, studentCount: 2 });
    expect((await get('/api/results?groupId=G-nobody', carol)).status).toBe(404);
  });

  it('ASM-067: dana does not see alice’s quiz results through a filter – overview 403 as today, list only narrows', async () => {
    // Without a filter dana sees only her quiz's results (R49); with her group (bart is a member) still only those.
    expect((await get('/api/results', dana)).body.elements.map((e: { quizId: string }) => e.quizId)).toEqual([
      'quiz-d',
    ]);
    const list = await get('/api/results?groupId=G-d', dana);
    expect(list.status).toBe(200);
    expect(list.body.elements.map((e: { quizId: string }) => e.quizId)).toEqual(['quiz-d']);
    expect((await get('/api/results?groupId=G-d&quizId=quiz-1', dana)).body.total).toBe(0);
    // The overview of alice's quiz: the results permission is checked first (403), before the filter (not 404).
    for (const g of ['G-d', 'G-a']) {
      const res = await get(`/api/results/overview?quizId=quiz-1&groupId=${g}`, dana);
      expect([res.status, res.body.code], g).toEqual([403, 'NOT_PERMITTED']);
    }
  });

  it('a student has no filter: groupId (even of her own group) → 403, nothing listed', async () => {
    await group('G-b', 'alice', ['bart']);
    const res = await get('/api/results?groupId=G-b', bart);
    expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
    // …and the same 403 for a group or course that does not exist: a student cannot probe which ids exist.
    for (const q of ['groupId=G-nobody', 'courseId=K-nobody']) {
      const probe = await get(`/api/results?${q}`, bart);
      expect([probe.status, probe.body.code], q).toEqual([403, 'NOT_PERMITTED']);
    }
    expect((await get('/api/results', bart)).body.total).toBe(2);
    // AUD-005: the 403 of the role gate is audited, with the filter's actions.
    expect(deniedAudit()).toContainEqual({
      action: 'listquizresults',
      reason: expect.stringMatching(/^NOT_PERMITTED/),
      permissions: ['result.filter-group', 'result.filter-group-others'],
    });
    expect(deniedAudit()).toContainEqual({
      action: 'listquizresults',
      reason: expect.stringMatching(/^NOT_PERMITTED/),
      permissions: ['result.filter-course'],
    });
  });

  it('a malformed groupId or courseId is 400 before anything is looked up', async () => {
    for (const q of ['groupId=a%20b', 'courseId=%00', `groupId=${'x'.repeat(65)}`]) {
      expect((await get(`/api/results?${q}`, alice)).status, q).toBe(400);
      expect((await get(`/api/results/overview?quizId=quiz-1&${q}`, alice)).status, q).toBe(400);
    }
  });
});

// ----------------------------------------------------------------------------------------------------- by course

describe('result filter by course (R87 narrowed 13. 12., CRS-032)', () => {
  it('alice + her own course → the current members of its groups and its users; a member who left is out', async () => {
    await course(
      'K-a',
      ['alice'],
      [
        { type: 'group', groupId: 'G-a2' },
        { type: 'user', userId: 'eva' },
      ],
    );
    expect(users((await get('/api/results?courseId=K-a', alice)).body)).toEqual(['erik', 'eva']);
    // #383: eva's trial from a time she was a teacher (another result of hers) is left out of the overview.
    await result('eva', 0, 'quiz-1', false, false);
    const overview = await get('/api/results/overview?quizId=quiz-1&courseId=K-a', alice);
    expect(overview.body).toMatchObject({ attemptCount: 2, studentCount: 2, averagePercentage: 65 });
    // CRS-016 / CRS-032: current members – erik leaves G-a2.
    await h.t.db.collection(GROUPS).updateOne({ _id: 'G-a2' as never }, { $set: { memberIds: [] } });
    expect(users((await get('/api/results?courseId=K-a', alice)).body)).toEqual(['eva']);
  });

  it('a course granted "to all signed-in" does not narrow (CRS-032); group and course together = both', async () => {
    await course('K-all', ['alice'], [{ type: 'all-authenticated' }]);
    expect((await get('/api/results?courseId=K-all', alice)).body.total).toBe(5);
    await course(
      'K-a',
      ['alice'],
      [
        { type: 'group', groupId: 'G-a' },
        { type: 'user', userId: 'eva' },
      ],
    );
    // G-a = bart, bert; K-a = bart, bert, eva → both: bart, bert. With G-a2 (erik) nobody.
    expect(users((await get('/api/results?courseId=K-a&groupId=G-a', alice)).body)).toEqual(['bart', 'bert']);
    expect((await get('/api/results?courseId=K-a&groupId=G-a2', alice)).body.total).toBe(0);
  });

  it('alice + dana’s course → 403 (the course is visible, Q10 A); a course that does not exist → 404; carol any', async () => {
    await course('K-d', ['dana'], [{ type: 'group', groupId: 'G-d' }]);
    for (const url of ['/api/results?courseId=K-d', '/api/results/overview?quizId=quiz-1&courseId=K-d']) {
      const res = await get(url, alice);
      expect([res.status, res.body.code], url).toEqual([403, 'NOT_PERMITTED']);
      expect(JSON.stringify(res.body)).not.toMatch(/zoe|bart/);
      expect((await get(url.replace('K-d', 'K-nobody'), alice)).status, url).toBe(404);
    }
    // AUD-005: the 403 of another teacher's course is audited (operation + the filter's action).
    for (const action of ['listquizresults', 'getquizresultsoverview'])
      expect(deniedAudit()).toContainEqual({
        action,
        reason: expect.stringMatching(/^NOT_PERMITTED/),
        permissions: ['result.filter-course'],
      });
    expect(users((await get('/api/results?courseId=K-d', carol)).body)).toEqual(['bart', 'zoe']);
    // A co-owned course is the co-owner's too.
    await course('K-ad', ['dana', 'alice'], [{ type: 'user', userId: 'zoe' }]);
    expect(users((await get('/api/results?courseId=K-ad', alice)).body)).toEqual(['zoe']);
  });
});

// ------------------------------------------------------------------------------------- thresholds over the filter

describe('AN-064: the analysis thresholds count the filtered students only', () => {
  /** 12 students s0…s11 on quiz-1 (the default five stay too): enough for every threshold without a filter. */
  async function twelve() {
    for (let i = 0; i < 12; i++) await result(`s${i}`, 100 - i * 8, 'quiz-1', i < 6);
  }
  const qc = (body: { questions: { questionId: string }[] }) =>
    body.questions.find((q) => q.questionId === 'qc') as Record<string, unknown>;

  it('a group of 6 (≥ 5, < 10): wrong answers yes, discrimination null – though the quiz has 17 students', async () => {
    await twelve();
    const all = (await get('/api/results/overview?quizId=quiz-1', alice)).body;
    expect(typeof qc(all).discrimination).toBe('number');
    await group('G-6', 'alice', ['s0', 's1', 's2', 's6', 's7', 's8']);
    const six = (await get('/api/results/overview?quizId=quiz-1&groupId=G-6', alice)).body;
    expect(six.studentCount).toBe(6);
    expect(qc(six).discrimination).toBeNull();
    expect((qc(six).wrongAnswers as unknown[]).length).toBeGreaterThan(0);
  });

  it('#383: staff in a group do not lift it over the 5-student threshold', async () => {
    await twelve();
    for (const u of ['t1', 't2']) await result(u, 10, 'quiz-1', false, false);
    await group('G-4s', 'alice', ['s6', 's7', 's8', 's9', 't1', 't2']);
    const body = (await get('/api/results/overview?quizId=quiz-1&groupId=G-4s', alice)).body;
    expect(body).toMatchObject({ attemptCount: 4, studentCount: 4 });
    expect(qc(body).wrongAnswers).toEqual([]);
  });

  it('a group of 4 (< 5): no wrong answers either – the same quiz without the filter has them', async () => {
    await twelve();
    expect(((qc((await get('/api/results/overview?quizId=quiz-1', alice)).body).wrongAnswers ?? []) as []).length).toBe(
      2,
    );
    await group('G-4', 'alice', ['s6', 's7', 's8', 's9']);
    const four = (await get('/api/results/overview?quizId=quiz-1&groupId=G-4', alice)).body;
    expect(four.studentCount).toBe(4);
    expect(qc(four).wrongAnswers).toEqual([]);
    expect(qc(four).discrimination).toBeNull();
  });
});

// ------------------------------------------------------------------------------- every filter cell over HTTP

describe('the result.filter-* cells: HTTP answers what the matrix decides (each role, own and foreign)', () => {
  const ROLES = ['student', 'teacher', 'admin'] as const;
  const cases = ROLES.flatMap((role) =>
    (['own', 'foreign'] as const).flatMap((whose) =>
      (['group', 'course'] as const).map((kind) => ({ role, whose, kind })),
    ),
  );
  it.each(cases.map((c) => [`${c.role} ${c.whose} ${c.kind}`, c] as const))('%s', async (_, c) => {
    const sub = `${c.role}-sub`;
    const ownerId = c.whose === 'own' ? sub : 'someone-else';
    const principal = { sub, roles: new Set([c.role]) };
    const decision =
      c.kind === 'group'
        ? decide(matrix, FILTER_GROUP_ACTIONS, principal, {
            conditions: { 'group-owner': c.whose === 'own', 'not-group-owner': c.whose !== 'own' },
          })
        : decide(matrix, FILTER_COURSE_ACTIONS, principal, { conditions: { 'course-owner': c.whose === 'own' } });
    if (c.kind === 'group') await group('G-x', ownerId, ['bart']);
    else await course('K-x', [ownerId], [{ type: 'user', userId: 'bart' }]);
    const res = await get(`/api/results?${c.kind === 'group' ? 'groupId=G-x' : 'courseId=K-x'}`, () =>
      h.auth(sub, [c.role]),
    );
    if (decision.ok) expect(res.status).toBe(200);
    else
      expect([res.status, res.body.code]).toEqual([
        decision.error.code === 'NOT_FOUND' ? 404 : 403,
        decision.error.code,
      ]);
  });
});

// ------------------------------------------------------------- the group decision itself (no second layer behind it)

describe('ResultScope: the matrix decides the group filter, not the visibility inside memberIdsOf', () => {
  /** A CoursesPublicApi whose memberIdsOf filters nothing: only the matrix decision can refuse a foreign group. */
  const stub = (owner: string | null) => {
    const memberIdsOf = vi.fn(async () => ['bart', 'zoe']);
    const api = {
      groupOwnerOf: vi.fn(async () => owner),
      memberIdsOf,
      courseOwnersOf: vi.fn(async () => null),
      studentScopeOfCourse: vi.fn(async () => null),
    } as unknown as CoursesPublicApi;
    const audit = { record: vi.fn() } as unknown as AuditLog;
    return { scope: new ResultScope(matrix, audit, api), memberIdsOf, audit };
  };
  const teacher: Principal = { sub: 'alice', roles: new Set(['teacher']) } as Principal;

  it('another teacher’s group → 404 from the decision; the members are never read; audited', async () => {
    const { scope, memberIdsOf, audit } = stub('dana');
    await expect(scope.studentsOf({ groupId: 'G-d' }, teacher, 'listQuizResults')).rejects.toMatchObject({
      appError: { code: 'NOT_FOUND' },
    });
    expect(memberIdsOf).not.toHaveBeenCalled();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'listQuizResults', outcome: 'denied', userId: 'alice' }),
    );
  });

  it('her own group → its members (read after the decision); the admin → any group', async () => {
    const own = stub('alice');
    expect(await own.scope.studentsOf({ groupId: 'G-a' }, teacher, 'listQuizResults')).toEqual(['bart', 'zoe']);
    expect(own.memberIdsOf).toHaveBeenCalledOnce();
    const admin = stub('dana');
    const carol = { sub: 'carol', roles: new Set(['admin']) } as Principal;
    expect(await admin.scope.studentsOf({ groupId: 'G-d' }, carol, 'listQuizResults')).toEqual(['bart', 'zoe']);
  });
});
