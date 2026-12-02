// Results end to end (M3-5 Done): who sees which result (R49, ASM-055) with alice / dana / bart / carol, the owner
// projection from quiz events (versions, tombstone), correct answers only under R47, the admin's audited reads (Q4),
// filters (R46), the per-quiz overview (ASM-060), and every matrix cell of the assessment operations over HTTP.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  cellCases,
  IDEMPOTENCY_COLLECTION,
  JOBS_COLLECTION,
  OUTBOX_COLLECTION,
  requiredRoles,
  type CellCase,
} from '@mish/service-kit';
import {
  ATTEMPTS_COLLECTION,
  QUIZ_OWNERS_COLLECTION,
  RESULTS_COLLECTION,
  type AttemptDocument,
  type QuizOwnerDocument,
  type ResultDocument,
} from './attempt';
import { AssessmentPublicApi } from './index';
import { correctAnswers, expectShape, fullQuiz, K, matrix, startHarness, type Harness } from './harness.fixture';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  for (const c of [
    ATTEMPTS_COLLECTION,
    RESULTS_COLLECTION,
    QUIZ_OWNERS_COLLECTION,
    JOBS_COLLECTION,
    IDEMPOTENCY_COLLECTION,
    OUTBOX_COLLECTION,
    'kit_consumed',
  ]) {
    await h.t.db.collection(c).deleteMany({});
  }
  h.quizzes.quizzes.clear();
  h.quizzes.put('quiz-1');
  h.clock.set('2026-01-15T10:00:00.000Z');
});

const alice = () => h.auth('alice', ['teacher']);
const dana = () => h.auth('dana', ['teacher']);
const bart = () => h.auth('bart', ['student']);
const bert = () => h.auth('bert', ['student']);
const carol = () => h.auth('carol', ['admin']);
const results = () => h.t.db.collection<ResultDocument>(RESULTS_COLLECTION);
const owners = () => h.t.db.collection<QuizOwnerDocument>(QUIZ_OWNERS_COLLECTION);

/** bart (or `who`) takes the quiz and submits the given number of correct answers; returns the result id. */
async function takeQuiz(quizId = 'quiz-1', who = bart, correct = 6): Promise<string> {
  const started = await h
    .http()
    .post('/api/attempts')
    .set(await who())
    .send({ quizId });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  const res = await h
    .http()
    .post(`/api/attempts/${started.body.attemptId}/submit`)
    .set({ ...(await who()), 'Idempotency-Key': `key-${started.body.attemptId}` })
    .send({ answers: correctAnswers(started.body).slice(0, correct) });
  expect(res.status).toBe(201);
  return res.body.id as string;
}
async function ownerEvent(
  quizId: string,
  ownerId: string,
  version: number,
  type: 'QuizChanged' | 'QuizDeleted' = 'QuizChanged',
) {
  await h.publish(type, {
    quizId,
    name: 'Kvíz o mozku',
    state: 'published',
    ownerId,
    chapterId: 'ch-1',
    modelIds: [],
    version,
  });
  await h.relay();
}
const get = async (url: string, who: () => Promise<Record<string, string>>) =>
  h
    .http()
    .get(url)
    .set(await who());
const ids = (body: { elements: { id: string }[] }) => body.elements.map((e) => e.id);
const auditLines = () =>
  h.log.lines().filter((l) => l['event.dataset'] === 'mish.audit' && String(l['event.action']).startsWith('result.'));

// ---------------------------------------------------------------------------------------------- visibility (R49)

describe('who sees a result (R49, ASM-055, AUTH-014)', () => {
  it('ASM-055: bart sees his own, alice (owner) sees it with the name, dana sees nothing (list empty, detail 403, overview 403)', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz();
    const own = await get('/api/results', bart);
    expect(ids(own.body)).toEqual([id]);
    expect(own.body.elements[0]).not.toHaveProperty('userName');
    expectShape('QuickQuizResultPage', own.body);

    const teacher = await get('/api/results', alice);
    expect(ids(teacher.body)).toEqual([id]);
    expect(teacher.body.elements[0].userName).toBe('Bart Student');
    expect((await get(`/api/results/${id}`, alice)).status).toBe(200);
    expect((await get('/api/results/overview?quizId=quiz-1', alice)).status).toBe(200);

    const other = await get('/api/results', dana);
    expect(other.body).toEqual({ total: 0, page: 0, elements: [] });
    const detail = await get(`/api/results/${id}`, dana);
    expect(detail.status).toBe(403);
    expect(detail.body.code).toBe('NOT_PERMITTED');
    expect((await get(`/api/results/${id}/summary`, dana)).status).toBe(403);
    expect((await get('/api/results/overview?quizId=quiz-1', dana)).status).toBe(403);
    // another student
    expect((await get(`/api/results/${id}`, bert)).status).toBe(403);
    expect(ids((await get(`/api/results?userId=bart`, bert)).body)).toEqual([]);
    expect((await get('/api/results/overview?quizId=quiz-1', bart)).body.code).toBe('ROLE_REQUIRED');
  });

  it('QZ-044/ASM-055: after changeQuizOwner (QuizChanged v2) dana sees the results and alice no longer; a late v1 changes nothing', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz();
    await ownerEvent('quiz-1', 'dana', 2);
    expect(ids((await get('/api/results', dana)).body)).toEqual([id]);
    expect((await get(`/api/results/${id}`, dana)).status).toBe(200);
    expect(ids((await get('/api/results', alice)).body)).toEqual([]);
    expect((await get(`/api/results/${id}`, alice)).status).toBe(403);
    await ownerEvent('quiz-1', 'alice', 1);
    expect(await owners().findOne({ _id: 'quiz-1' })).toMatchObject({ ownerId: 'dana', version: 2 });
  });

  it('ASM-043: after QuizDeleted the result stays readable by the student and the last owner; a delayed change cannot revive the quiz', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz();
    h.quizzes.quizzes.get('quiz-1')!.deleted = true;
    await ownerEvent('quiz-1', 'dana', 3, 'QuizDeleted');
    await ownerEvent('quiz-1', 'alice', 2);
    expect(await owners().findOne({ _id: 'quiz-1' })).toMatchObject({ ownerId: 'dana', version: 3, deleted: true });
    const mine = await get(`/api/results/${id}`, bart);
    expect(mine.status).toBe(200);
    expect(mine.body.items).toHaveLength(6);
    expect(mine.body.maxScore).toBe(27);
    expect(mine.body.showsCorrectAnswers).toBe(false);
    expect((await get(`/api/results/${id}`, dana)).status).toBe(200);
    expect((await get(`/api/results/${id}`, alice)).status).toBe(403);
    // the projection keeps the tombstone without expiry (results outlive the quiz)
    expect(await owners().findOne({ _id: 'quiz-1' })).not.toHaveProperty('expireAt');
  });

  it('AS-05: a result of a quiz whose QuizChanged has not arrived yet is seen by the student and the admin only', async () => {
    const id = await takeQuiz();
    expect((await get(`/api/results/${id}`, alice)).status).toBe(403);
    expect((await get(`/api/results/${id}`, carol)).status).toBe(200);
    expect((await get(`/api/results/${id}`, bart)).status).toBe(200);
  });

  it('owner events are idempotent by eventId (redelivery) and consumed by this module only once', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    await h.t.db
      .collection(OUTBOX_COLLECTION)
      .updateMany({}, { $set: { status: 'pending', availableAt: new Date(0) } });
    await h.relay();
    expect(await h.t.db.collection('kit_consumed').countDocuments({ consumer: 'assessment.quiz-owners' })).toBe(1);
  });
});

// --------------------------------------------------------------------------------------------- correct answers (R47)

describe('correct answers (R47, ASM-053)', () => {
  it('ASM-053: setting off → bart without correctAnswer; alice (owner) and carol (admin) with it; dana not at all', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz(undefined, undefined, 2);
    const student = (await get(`/api/results/${id}`, bart)).body;
    expect(student.showsCorrectAnswers).toBe(false);
    expect(JSON.stringify(student)).not.toMatch(/"correctAnswer"|kanarek/i);
    for (const who of [alice, carol]) {
      const body = (await get(`/api/results/${id}`, who)).body;
      expect(body.showsCorrectAnswers).toBe(true);
      expect(body.items.every((i: { correctAnswer?: unknown }) => i.correctAnswer !== undefined)).toBe(true);
      expect(body.items[2].correctAnswer).toEqual({
        type: 'OPEN_TEXT',
        acceptableAnswers: [K, `${K} b`],
        exactMatch: false,
      });
      expectShape('QuizResult', body);
    }
  });

  it('ASM-053: turned on after the submission, the student sees it at the next read (value at display time); off again hides it', async () => {
    const id = await takeQuiz();
    h.quizzes.quizzes.get('quiz-1')!.quiz = fullQuiz({ showCorrectAnswers: true });
    const on = (await get(`/api/results/${id}`, bart)).body;
    expect(on.showsCorrectAnswers).toBe(true);
    expect(on.items[0].correctAnswer).toEqual({ type: 'SINGLE_CHOICE', itemId: 'o1-2' });
    h.quizzes.quizzes.get('quiz-1')!.quiz = fullQuiz({ showCorrectAnswers: false });
    expect(JSON.stringify((await get(`/api/results/${id}`, bart)).body)).not.toMatch(/"correctAnswer"/);
  });

  it('R47: for a deleted quiz the attempt snapshot decides', async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ showCorrectAnswers: true }) });
    const id = await takeQuiz();
    h.quizzes.quizzes.get('quiz-1')!.deleted = true;
    expect((await get(`/api/results/${id}`, bart)).body.showsCorrectAnswers).toBe(true);
    h.quizzes.put('quiz-2');
    const off = await takeQuiz('quiz-2');
    h.quizzes.quizzes.get('quiz-2')!.deleted = true;
    expect((await get(`/api/results/${off}`, bart)).body.showsCorrectAnswers).toBe(false);
  });

  it('AUTH-015: lists and the summary never carry items or the key, even for the owner', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz();
    for (const body of [
      (await get('/api/results', alice)).body,
      (await get(`/api/results/${id}/summary`, alice)).body,
    ]) {
      expect(JSON.stringify(body)).not.toMatch(/"items"|"correctAnswer"|kanarek/i);
    }
    expectShape('QuickQuizResult', (await get(`/api/results/${id}/summary`, alice)).body);
  });
});

// ------------------------------------------------------------------------------------------------- admin audit (Q4)

describe('the admin reads results with an audit record (Q4, R49, main 30. 11. decision 2)', () => {
  it('carol: one record per detail/summary read and one per list call with foreign results; none for the student or the owner', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const id = await takeQuiz();
    const before = auditLines().length;
    await get(`/api/results/${id}`, bart);
    await get(`/api/results/${id}`, alice);
    await get('/api/results', alice);
    expect(auditLines()).toHaveLength(before);

    expect((await get(`/api/results/${id}`, carol)).status).toBe(200);
    expect((await get(`/api/results/${id}/summary`, carol)).status).toBe(200);
    expect(ids((await get('/api/results?quizId=quiz-1', carol)).body)).toEqual([id]);
    const lines = auditLines().slice(before);
    expect(
      lines.map((l) => [
        l['event.action'],
        l['event.outcome'],
        l['user.id'],
        l['mish.entity.type'],
        l['mish.entity.id'],
      ]),
    ).toEqual([
      ['result.read-others', 'success', 'carol', 'result', id],
      ['result.read-others', 'success', 'carol', 'result', id],
      ['result.read-others', 'success', 'carol', 'result-list', 'quiz-1'],
    ]);
    // without content (AUD-003)
    expect(JSON.stringify(lines)).not.toMatch(/Bart|kanarek|percentage/i);
    // a list with only the admin's own results is not a foreign read
    const n = auditLines().length;
    await get('/api/results?userId=carol', carol);
    expect(auditLines()).toHaveLength(n);
  });
});

describe('the admin who owns the quiz as a teacher (Q4, DEVCR-M3-5 NIT-2)', () => {
  it('Q4: admin + teacher reading results of a quiz they own is not audited; of a foreign quiz it is', async () => {
    const ada = () => h.auth('ada', ['admin', 'teacher']);
    await ownerEvent('quiz-1', 'ada', 1);
    h.quizzes.put('quiz-2');
    await ownerEvent('quiz-2', 'alice', 1);
    const own = await takeQuiz('quiz-1');
    const foreign = await takeQuiz('quiz-2');
    const before = auditLines().length;
    expect((await get(`/api/results/${own}`, ada)).status).toBe(200);
    expect((await get(`/api/results/${own}/summary`, ada)).status).toBe(200);
    expect(ids((await get('/api/results?quizId=quiz-1', ada)).body)).toEqual([own]);
    expect(auditLines()).toHaveLength(before);
    expect((await get(`/api/results/${foreign}`, ada)).status).toBe(200);
    expect(ids((await get('/api/results?quizId=quiz-2', ada)).body)).toEqual([foreign]);
    expect(
      auditLines()
        .slice(before)
        .map((l) => [l['user.id'], l['mish.entity.type'], l['mish.entity.id']]),
    ).toEqual([
      ['ada', 'result', foreign],
      ['ada', 'result-list', 'quiz-2'],
    ]);
  });
});

describe('the erasure port (#110, R49, DEVCR-M3-5 NIT-3)', () => {
  it('R49: AssessmentPublicApi.erase is exported for the erasure operation and refuses loudly until #110 (M4)', async () => {
    const api = h.app.get(AssessmentPublicApi, { strict: false });
    expect(api).toBeInstanceOf(AssessmentPublicApi);
    await expect(api.erase('bart')).rejects.toThrow(/not implemented before #110/);
  });
});

// ------------------------------------------------------------------------------------------------ filters (R46, #91)

describe('filters and sorting (R46, ASM-059, #91)', () => {
  it('ASM-059: chapterId and latestPerQuiz=true return one own latest result per quiz of the chapter', async () => {
    h.quizzes.put('quiz-2', { quiz: fullQuiz({ chapterId: 'ch-2' }) });
    const r1 = await takeQuiz('quiz-1', bart, 1);
    h.clock.advance(60_000);
    const r2 = await takeQuiz('quiz-1', bart, 3);
    h.clock.advance(60_000);
    const r3 = await takeQuiz('quiz-2', bart, 6);
    await takeQuiz('quiz-1', bert, 6);
    expect(ids((await get('/api/results?chapterId=ch-1&latestPerQuiz=true', bart)).body)).toEqual([r2]);
    const latest = (await get('/api/results?latestPerQuiz=true', bart)).body;
    expect(ids(latest).sort()).toEqual([r2, r3].sort());
    expect(latest.total).toBe(2);
    expect(ids((await get('/api/results?chapterId=ch-1', bart)).body)).toEqual([r2, r1]);
    // latestPerQuiz never returns someone else's results, not even to the admin
    expect(ids((await get('/api/results?latestPerQuiz=true', carol)).body)).toEqual([]);
  });

  it('#91: sort by percentage and by student; quizId, userId, name and date filters; paging with total', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    const low = await takeQuiz('quiz-1', bart, 1);
    h.clock.advance(60_000);
    const high = await takeQuiz('quiz-1', bert, 6);
    const byScore = (await get('/api/results?sortBy=percentage&sortDir=asc', alice)).body;
    expect(ids(byScore)).toEqual([low, high]);
    expect(ids((await get('/api/results?sortBy=userName&sortDir=desc', alice)).body)).toEqual([high, low]);
    expect(ids((await get('/api/results?userId=bert', alice)).body)).toEqual([high]);
    expect(ids((await get('/api/results?name=MOZKU', alice)).body)).toHaveLength(2);
    expect(ids((await get('/api/results?name=jiný', alice)).body)).toEqual([]);
    expect(ids((await get('/api/results?createdFrom=2026-01-15T10:00:30Z', alice)).body)).toEqual([high]);
    const page = (await get('/api/results?size=1&page=1', alice)).body;
    expect(page).toMatchObject({ total: 2, page: 1 });
    expect(ids(page)).toEqual([low]);
    expect((await get('/api/results?sortBy=answers', alice)).status).toBe(400);
    expect((await get('/api/results?name=%00', alice)).status).toBe(400);
  });

  it('SRC-021 (#253): repeated quizId, chapterId and userId are an OR within the filter; access still applies; at most 20', async () => {
    h.quizzes.put('quiz-2', { quiz: fullQuiz({ chapterId: 'ch-2' }) });
    await ownerEvent('quiz-1', 'alice', 1);
    await ownerEvent('quiz-2', 'alice', 1);
    const a = await takeQuiz('quiz-1', bart, 1);
    h.clock.advance(60_000);
    const b = await takeQuiz('quiz-2', bart, 3);
    h.clock.advance(60_000);
    const c = await takeQuiz('quiz-1', bert, 6);
    const sorted = (q: string, who = alice) => get(`/api/results?sortBy=created&sortDir=asc&${q}`, who);
    expect(ids((await sorted('quizId=quiz-1&quizId=quiz-2')).body)).toEqual([a, b, c]);
    expect(ids((await sorted('chapterId=ch-1&chapterId=ch-2&userId=bart')).body)).toEqual([a, b]);
    expect(ids((await sorted('userId=bart&userId=bert&quizId=quiz-1')).body)).toEqual([a, c]);
    // A student asking for someone else's results among their own still sees only their own (a filter, R49).
    expect(ids((await sorted('userId=bart&userId=bert', bart)).body)).toEqual([a, b]);
    const refused = await sorted(Array.from({ length: 21 }, (_, i) => `userId=u${i}`).join('&'));
    expect(refused.status).toBe(400);
    expect(refused.body.errors[0]).toMatchObject({ parameter: 'userId' });
  });
});

// ----------------------------------------------------------------------------------------------- overview (ASM-060)

describe('overview (ASM-060, #56)', () => {
  it('ASM-060: counted from results for the owner and the admin; unknown quiz 404', async () => {
    await ownerEvent('quiz-1', 'alice', 1);
    await takeQuiz('quiz-1', bart, 6);
    await takeQuiz('quiz-1', bert, 1);
    const o = (await get('/api/results/overview?quizId=quiz-1', alice)).body;
    expect(o).toMatchObject({ quizId: 'quiz-1', quizName: 'Kvíz o mozku', attemptCount: 2, studentCount: 2 });
    expect(o.averagePercentage).toBeCloseTo((100 + (2 / 27) * 100) / 2, 6);
    expect(o.questions[0]).toMatchObject({ questionId: 'q1', resultCount: 2, correctShare: 1, unansweredShare: 0 });
    expect(o.questions[1]).toMatchObject({ questionId: 'q2', correctShare: 0.5, unansweredShare: 0.5 });
    expectShape('QuizResultsOverview', o);
    expect(JSON.stringify(o)).not.toMatch(/kanarek|Bart/i);
    expect((await get('/api/results/overview?quizId=quiz-1', carol)).status).toBe(200);
    expect((await get('/api/results/overview?quizId=nobody-knows', carol)).status).toBe(404);
    expect((await get('/api/results/overview', carol)).status).toBe(400);
  });
});

// ------------------------------------------------------------------------------------------- no edit or delete (S10)

describe('results and attempts cannot be changed (ASM-061, S10)', () => {
  it('ASM-061: no route edits or deletes a result or an attempt', async () => {
    const id = await takeQuiz();
    const attemptId = (await results().findOne({ _id: id }))!.attemptId;
    for (const [method, url] of [
      ['delete', `/api/results/${id}`],
      ['put', `/api/results/${id}`],
      ['patch', `/api/results/${id}`],
      ['post', '/api/results'],
      ['delete', `/api/attempts/${attemptId}`],
      ['put', `/api/attempts/${attemptId}`],
    ] as const) {
      const call = h.http()[method](url);
      expect((await call.set(await carol())).status, `${method} ${url}`).toBe(404);
    }
    expect(await results().countDocuments({ _id: id })).toBe(1);
  });
});

// --------------------------------------------------------------------------------------- generated matrix cells (W4)

const OPS = [
  'startQuizAttempt',
  'getQuizAttemptState',
  'listMyAttempts',
  'getQuizAttempt',
  'saveAttemptAnswer',
  'submitQuizAttempt',
  'listQuizResults',
  'getQuizResult',
  'getQuizResultSummary',
  'getQuizResultsOverview',
];
const cases = OPS.flatMap((op) => cellCases(matrix, op, { complementary: [['published', 'draft']] }));

/** Seeds what the case's facts describe: the quiz (state, chapter access), an attempt and a result, the owner. */
async function seedCase(c: CellCase, sub: string): Promise<void> {
  const facts = c.resource(sub);
  const cond = facts.conditions ?? {};
  h.quizzes.put('quiz-1', {
    state: cond['published'] === false ? 'draft' : 'published',
    chapterAccess: cond['chapter-access'] !== false,
    ownerId: facts.ownerId ?? 'someone-else',
    quiz: fullQuiz({ showCorrectAnswers: cond['show-correct-answers'] === true }),
  });
  const userId = facts.userId ?? 'someone-else';
  const now = h.clock.now();
  const quiz = await h.quizzes.getQuizForAttempt('quiz-1', { sub: 'x', roles: new Set(['teacher']) });
  const { snapshotForAttempt, createAttemptPlan, seededRng } = await import('@mish/quiz-core/attempt');
  const snap = snapshotForAttempt(quiz!.quiz, h.quizzes.quizzes.get('quiz-1')!.models);
  if (!snap.ok) throw new Error('seed snapshot');
  await h.t.db.collection<AttemptDocument>(ATTEMPTS_COLLECTION).insertOne({
    _id: 'att-1',
    userId,
    quizId: 'quiz-1',
    number: 1,
    state: 'in-progress',
    startedAt: now,
    deadline: null,
    timeLimit: 0,
    maxAttempts: null,
    showCorrectAnswers: false,
    quizName: 'Kvíz',
    chapterId: 'ch-1',
    chapterName: 'Mozek',
    snapshot: snap.snapshot,
    plan: createAttemptPlan(snap.snapshot, seededRng('test-only')),
    answers: {},
    writeCount: 0,
    resultId: null,
    endedAt: null,
  });
  await results().insertOne({
    _id: 'res-1',
    quizId: 'quiz-1',
    attemptId: 'att-0',
    attemptNumber: 1,
    userId,
    userName: null,
    name: 'Kvíz',
    chapterId: 'ch-1',
    chapterName: 'Mozek',
    completion: 'submitted',
    maxScore: 0,
    totalScore: 0,
    percentage: 0,
    showCorrectAnswers: false,
    items: [],
    created: now,
  });
  await owners().insertOne({
    _id: 'quiz-1',
    ownerId: cond['quiz-owner'] === true ? sub : 'someone-else',
    version: 1,
    deleted: false,
  });
}

async function callCase(c: CellCase) {
  const sub = `${c.role}-sub`;
  await seedCase(c, sub);
  const headers = await h.auth(sub, [c.role]);
  switch (c.operationId) {
    case 'startQuizAttempt':
      return h.http().post('/api/attempts').set(headers).send({ quizId: 'quiz-1' });
    case 'getQuizAttemptState':
      return h.http().get('/api/attempts?quizId=quiz-1').set(headers);
    case 'listMyAttempts':
      return h.http().get('/api/attempts/mine?state=in-progress').set(headers);
    case 'getQuizAttempt':
      return h.http().get('/api/attempts/att-1').set(headers);
    case 'saveAttemptAnswer':
      return h
        .http()
        .put('/api/attempts/att-1/answers/q3')
        .set(headers)
        .send({ clientSeq: 1, answer: { type: 'OPEN_TEXT', text: 'x' } });
    case 'submitQuizAttempt':
      return h
        .http()
        .post('/api/attempts/att-1/submit')
        .set({ ...headers, 'Idempotency-Key': 'cell-key-1' })
        .send({ answers: [] });
    case 'listQuizResults':
      return h.http().get('/api/results').set(headers);
    case 'getQuizResult':
      return h.http().get('/api/results/res-1').set(headers);
    case 'getQuizResultSummary':
      return h.http().get('/api/results/res-1/summary').set(headers);
    case 'getQuizResultsOverview':
      return h.http().get('/api/results/overview?quizId=quiz-1').set(headers);
    default:
      throw new Error(`no call for ${c.operationId}`);
  }
}

describe('assessment: every matrix cell over HTTP (generated)', () => {
  it.each(cases.filter((c) => c.shadowedBy === undefined).map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const res = await callCase(c);
    if (c.operationId === 'listQuizResults') {
      expect(res.status).toBe(200);
      expect(ids(res.body).includes('res-1')).toBe(c.expected.allowed);
      return;
    }
    if (c.operationId === 'listMyAttempts') {
      // ASM-065: a filter of own attempts like the state: allowed lists att-1, denied an empty list (never 403/404).
      expect(res.status).toBe(200);
      expect((res.body as { attemptId: string }[]).some((a) => a.attemptId === 'att-1')).toBe(c.expected.allowed);
      return;
    }
    if (c.operationId === 'getQuizAttemptState') {
      // A filter of own attempts: allowed shows the running attempt, denied an empty state (never 403/404).
      expect(res.status).toBe(200);
      expect(res.body.running?.attemptId === 'att-1').toBe(c.expected.allowed);
      return;
    }
    if (c.expected.allowed) {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      return;
    }
    const facts = c.resource(`${c.role}-sub`).conditions ?? {};
    // Documented exception (main 30. 11. decision 1, D7): a quiz a student may not see does not exist for them – the
    // port answers null and the loader 404s before the matrix would say 403.
    const invisible =
      c.operationId === 'startQuizAttempt' &&
      c.role === 'student' &&
      (facts['published'] === false || facts['chapter-access'] === false);
    expect(res.status).toBe(invisible ? 404 : c.expected.status);
    const roleGate = requiredRoles(matrix, c.operationId);
    const code =
      roleGate.length > 0 && !roleGate.includes(c.role)
        ? 'ROLE_REQUIRED'
        : invisible || c.expected.status === 404
          ? 'NOT_FOUND'
          : 'NOT_PERMITTED';
    expect(res.body.code).toBe(code);
    // A refused call changes nothing (AUTH-011).
    expect(await h.t.db.collection(ATTEMPTS_COLLECTION).countDocuments({})).toBe(1);
    expect(await h.t.db.collection<AttemptDocument>(ATTEMPTS_COLLECTION).findOne({ _id: 'att-1' })).toMatchObject({
      state: 'in-progress',
      answers: {},
    });
  });

  it('the generated cases cover every assessment operation with allowed and denied cells', () => {
    for (const op of OPS) {
      const mine = cases.filter((c) => c.operationId === op && c.shadowedBy === undefined);
      expect(
        mine.some((c) => c.expected.allowed),
        op,
      ).toBe(true);
      expect(
        mine.some((c) => !c.expected.allowed),
        op,
      ).toBe(true);
    }
  });
});
