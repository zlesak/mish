// The assessment module's attempts end to end on a Testcontainers Mongo replica set (M3-5 Done): start, state, saves,
// submission and the close after the deadline with a fake clock (R44), concurrency (S8), hostile answers (S7), the
// answer-key canary over every student operation (S1) and logs without answers (S11).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { IDEMPOTENCY_COLLECTION, JOBS_COLLECTION } from '@mish/service-kit';
import {
  ATTEMPTS_COLLECTION,
  RESULTS_COLLECTION,
  type AttemptDocument,
  type ResultDocument,
} from '../../../src/modules/assessment/attempt';
import { ATTEMPT_CLOSE_JOB, cryptoRng } from '../../../src/modules/assessment/attempts.service';
import {
  AREA,
  AREAS,
  correctAnswers,
  expectProblem,
  expectShape,
  fullQuiz,
  K,
  letterFor,
  startHarness,
  type Harness,
} from './harness.fixture';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  for (const c of [ATTEMPTS_COLLECTION, RESULTS_COLLECTION, JOBS_COLLECTION, IDEMPOTENCY_COLLECTION, 'kit_outbox']) {
    await h.t.db.collection(c).deleteMany({});
  }
  h.quizzes.quizzes.clear();
  h.quizzes.put('quiz-1');
  h.clock.set('2026-01-15T10:00:00.000Z');
});

const bart = () => h.auth('bart', ['student']);
const attempts = () => h.t.db.collection<AttemptDocument>(ATTEMPTS_COLLECTION);
const results = () => h.t.db.collection<ResultDocument>(RESULTS_COLLECTION);

async function start(quizId = 'quiz-1', who = bart) {
  return h
    .http()
    .post('/api/attempts')
    .set(await who())
    .send({ quizId });
}
async function startId(quizId = 'quiz-1', who = bart): Promise<string> {
  const res = await start(quizId, who);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.attemptId as string;
}
async function save(id: string, questionId: string, clientSeq: number, answer: unknown, who = bart) {
  return h
    .http()
    .put(`/api/attempts/${id}/answers/${questionId}`)
    .set(await who())
    .send({ clientSeq, answer });
}
let keys = 0;
async function submit(id: string, answers: unknown[] = [], who = bart, key = `submit-key-${++keys}`) {
  return h
    .http()
    .post(`/api/attempts/${id}/submit`)
    .set({ ...(await who()), 'Idempotency-Key': key })
    .send({ answers });
}
async function getAttempt(id: string, who = bart) {
  return h
    .http()
    .get(`/api/attempts/${id}`)
    .set(await who());
}

// ---------------------------------------------------------------------------------------------------------- start

describe('start (ASM-001…005, ASM-049, R43, D7)', () => {
  it('ASM-001: a new attempt has its own id and number 1 per quiz; Location; student shape (ASM-056)', async () => {
    h.quizzes.put('quiz-2');
    const res = await start();
    expect(res.status).toBe(201);
    expect(res.headers['location']).toBe(`/api/attempts/${res.body.attemptId}`);
    expect(res.body).toMatchObject({
      quizId: 'quiz-1',
      number: 1,
      state: 'in-progress',
      attemptsUsed: 1,
      resultId: null,
    });
    expect(res.body.questions).toHaveLength(6);
    expectShape('Attempt', res.body);
    const other = await start('quiz-2');
    expect(other.body.number).toBe(1);
    expect(other.body.attemptId).not.toBe(res.body.attemptId);
  });

  it('ASM-002/ASM-005: deadline = server start + limit; serverNow and remainingSeconds from the server clock', async () => {
    const res = await start();
    expect(res.body).toMatchObject({
      startedAt: '2026-01-15T10:00:00.000Z',
      deadline: '2026-01-15T10:15:00.000Z',
      serverNow: '2026-01-15T10:00:00.000Z',
      remainingSeconds: 900,
      timeLimit: 15,
    });
    h.clock.set('2026-01-15T10:10:00.000Z');
    expect((await getAttempt(res.body.attemptId)).body).toMatchObject({
      remainingSeconds: 300,
      serverNow: '2026-01-15T10:10:00.000Z',
    });
    // a close job for deadline + tolerance was enqueued with the attempt (R44)
    const job = await h.t.db.collection(JOBS_COLLECTION).findOne({ kind: ATTEMPT_CLOSE_JOB });
    expect(job).toMatchObject({
      payload: { attemptId: res.body.attemptId },
      runAt: new Date('2026-01-15T10:15:15.000Z'),
    });
  });

  it('ASM-003: a quiz without a limit has no deadline, no remaining time and no close job', async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ timeLimit: 0 }) });
    const res = await start();
    expect(res.body).toMatchObject({ deadline: null, remainingSeconds: null, timeLimit: 0 });
    expect(await h.t.db.collection(JOBS_COLLECTION).countDocuments({ kind: ATTEMPT_CLOSE_JOB })).toBe(0);
  });

  it('ASM-004: a second start returns the running attempt (200) without moving the deadline', async () => {
    const first = await start();
    h.clock.set('2026-01-15T10:10:00.000Z');
    const again = await start();
    expect(again.status).toBe(200);
    expect(again.headers['location']).toBeUndefined();
    expect(again.body).toMatchObject({
      attemptId: first.body.attemptId,
      deadline: '2026-01-15T10:15:00.000Z',
      remainingSeconds: 300,
    });
  });

  it('ASM-004 (S8): 20 parallel starts create exactly one attempt', async () => {
    const res = await Promise.all(Array.from({ length: 20 }, () => start()));
    expect(
      res.every((r) => r.status === 200 || r.status === 201),
      JSON.stringify(res.map((r) => r.status)),
    ).toBe(true);
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    expect(new Set(res.map((r) => r.body.attemptId)).size).toBe(1);
    expect(await attempts().countDocuments({})).toBe(1);
  });

  it('ASM-049: maxAttempts 2 → a third start is 422 ATTEMPT_LIMIT_REACHED; a new attempt only after the previous closed, with the full limit', async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ maxAttempts: 2 }) });
    const a1 = await startId();
    expect((await submit(a1)).status).toBe(201);
    h.clock.set('2026-01-15T11:00:00.000Z');
    const a2 = await start();
    expect(a2.body).toMatchObject({ number: 2, attemptsUsed: 2, deadline: '2026-01-15T11:15:00.000Z', maxAttempts: 2 });
    // running → the same attempt, not a limit error
    expect((await start()).status).toBe(200);
    expect((await submit(a2.body.attemptId)).status).toBe(201);
    const third = await start();
    expect(third.status).toBe(422);
    expect(third.body).toMatchObject({ code: 'ATTEMPT_LIMIT_REACHED', params: { maxAttempts: 2 } });
    expectProblem(third.body);
    expect(await attempts().countDocuments({})).toBe(2);
  });

  it('ASM-049 (S8): parallel starts at the limit never pass maxAttempts', async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ maxAttempts: 2 }) });
    await submit(await startId());
    const res = await Promise.all(Array.from({ length: 20 }, () => start()));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await attempts().countDocuments({})).toBe(2);
  });

  it('R43: a quiz with repair findings or a missing model cannot start (422 QUIZ_NEEDS_REPAIR, no findings to the student)', async () => {
    h.quizzes.put('quiz-1', { issues: [{ pointer: '/questions/5/key/areaId', code: 'AREA_NOT_FOUND' }] });
    const res = await start();
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('QUIZ_NEEDS_REPAIR');
    expect(res.body.errors).toBeUndefined();
    h.quizzes.put('quiz-1', { models: new Map() });
    expect((await start()).body.code).toBe('QUIZ_NEEDS_REPAIR');
    expect(await attempts().countDocuments({})).toBe(0);
  });

  it('D7 (main decision 1): a draft or ungranted quiz is 404 for a student; a teacher who sees a foreign draft gets 403', async () => {
    h.quizzes.put('quiz-1', { state: 'draft' });
    expect((await start()).status).toBe(404);
    h.quizzes.put('quiz-2', { chapterAccess: false });
    expect((await start('quiz-2')).status).toBe(404);
    expect((await start('quiz-404')).status).toBe(404);
    const dana = await start('quiz-1', () => h.auth('dana', ['teacher']));
    expect(dana.status).toBe(403);
    expect(dana.body.code).toBe('NOT_PERMITTED');
    expect(await attempts().countDocuments({})).toBe(0);
  });

  it('start validates the quizId before anything is loaded (400 with the pointer)', async () => {
    const before = h.quizzes.calls;
    const res = await h
      .http()
      .post('/api/attempts')
      .set(await bart())
      .send({ quizId: 'a/b' });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ pointer: '/quizId', code: 'PATTERN' }]);
    expect(h.quizzes.calls).toBe(before);
    expect((await h.http().post('/api/attempts').send({ quizId: 'quiz-1' })).status).toBe(401);
  });

  it('ASM-050 (R41): the plan is stored in the attempt and stable after a reload', async () => {
    const res = await start();
    const order = res.body.questions.find((q: { questionId: string }) => q.questionId === 'q5').items;
    const again = await getAttempt(res.body.attemptId);
    expect(again.body.questions.find((q: { questionId: string }) => q.questionId === 'q5').items).toEqual(order);
    expect((await start()).body.questions).toEqual(res.body.questions);
    const doc = await attempts().findOne({ _id: res.body.attemptId });
    expect(doc!.plan.questions.find((p) => p.questionId === 'q5')!.order).toEqual(
      order.map((i: { itemId: string }) => i.itemId),
    );
  });

  it('R41 (main 30. 11.): the plan generator is a CSPRNG – no assessment source seeds a plan (guard)', () => {
    const dir = path.resolve(__dirname, '../../../src/modules/assessment');
    const sources = readdirSync(dir).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.fixture.ts'),
    );
    for (const f of sources) expect(readFileSync(path.join(dir, f), 'utf8'), f).not.toMatch(/seededRng|Math\.random/);
    const service = readFileSync(path.join(dir, 'attempts.service.ts'), 'utf8');
    expect(service).toMatch(/createAttemptPlan\(snap\.snapshot, cryptoRng\)/);
    expect(service).toMatch(/cryptoRng: Rng = \(\) => randomInt\(2 \*\* 32\) \/ 2 \*\* 32/);
    const draws = Array.from({ length: 1000 }, cryptoRng);
    expect(draws.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(new Set(draws).size).toBeGreaterThan(990);
  });
});

// ----------------------------------------------------------------------------------------------------------- state

describe('attempt state (R48, ASM-058)', () => {
  it('ASM-058: after unpublish or delete the own running attempt stays reachable; save and submit still pass', async () => {
    const id = await startId();
    await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'mozek' });
    h.quizzes.put('quiz-1', { state: 'draft' });
    expect((await start()).status).toBe(404);
    const state = await h
      .http()
      .get('/api/attempts?quizId=quiz-1')
      .set(await bart());
    expect(state.status).toBe(200);
    expect(state.body).toMatchObject({
      quizId: 'quiz-1',
      attemptsUsed: 1,
      maxAttempts: null,
      running: { attemptId: id, answeredCount: 1, questionCount: 6 },
    });
    expectShape('QuizAttemptState', state.body);
    h.quizzes.quizzes.get('quiz-1')!.deleted = true;
    expect((await save(id, 'q1', 1, { type: 'SINGLE_CHOICE', itemId: 'o1-1' })).status).toBe(200);
    const done = await submit(id);
    expect(done.status).toBe(201);
    expect(done.body.items.filter((i: { outcome: string }) => i.outcome !== 'unanswered')).toHaveLength(2);
    const after = await h
      .http()
      .get('/api/attempts?quizId=quiz-1')
      .set(await bart());
    expect(after.body).toMatchObject({ attemptsUsed: 1, running: null });
  });

  it("state is a filter of own attempts: another user sees an empty state, never someone else's attempt", async () => {
    await startId();
    const other = await h
      .http()
      .get('/api/attempts?quizId=quiz-1')
      .set(await h.auth('bert', ['student']));
    expect(other.body).toEqual({ quizId: 'quiz-1', attemptsUsed: 0, maxAttempts: null, running: null });
    const admin = await h
      .http()
      .get('/api/attempts?quizId=quiz-1')
      .set(await h.auth('carol', ['admin']));
    expect(admin.body.running).toBeNull();
    expect(
      (
        await h
          .http()
          .get('/api/attempts')
          .set(await bart())
      ).status,
    ).toBe(400);
  });

  it('ASM-048: reading the state after the tolerance closes the attempt (no job needed)', async () => {
    const id = await startId();
    h.clock.set('2026-01-15T10:15:15.001Z');
    const state = await h
      .http()
      .get('/api/attempts?quizId=quiz-1')
      .set(await bart());
    expect(state.body).toMatchObject({ attemptsUsed: 1, running: null });
    expect(await attempts().findOne({ _id: id })).toMatchObject({ state: 'closed' });
  });
});

// ------------------------------------------------------------------------------------------------------ own attempts

describe('own running attempts (ASM-065, R55, #63)', () => {
  const mine = async (query = 'state=in-progress', who = bart) =>
    h
      .http()
      .get(`/api/attempts/mine?${query}`)
      .set(await who());
  const erik = () => h.auth('erik', ['student']);

  it('ASM-065: running attempts of several quizzes, earlier deadline first, without a limit last; MyAttempt shape', async () => {
    h.quizzes.put('quiz-2', { quiz: fullQuiz({ name: 'Druhý kvíz', timeLimit: 5 }) });
    h.quizzes.put('quiz-3', { quiz: fullQuiz({ name: 'Bez limitu', timeLimit: 0 }) });
    const noLimit = await startId('quiz-3');
    const long = await startId('quiz-1');
    h.clock.set('2026-01-15T10:01:00.000Z');
    const short = await startId('quiz-2');
    const res = await mine();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.map((a: { attemptId: string }) => a.attemptId)).toEqual([short, long, noLimit]);
    expect(res.body[0]).toMatchObject({ quizId: 'quiz-2', quizName: 'Druhý kvíz', state: 'in-progress' });
    expect(res.body[2]).toMatchObject({ deadline: null, remainingSeconds: null });
    for (const a of res.body) expectShape('MyAttempt', a);
    // A summary only: no assignment, no answers, nothing the key derives from (S1).
    expect(JSON.stringify(res.body)).not.toContain(K);
    expect(Object.keys(res.body[0]).sort()).toEqual(
      [
        'answeredCount',
        'attemptId',
        'deadline',
        'number',
        'passPercent',
        'questionCount',
        'quizId',
        'quizName',
        'remainingSeconds',
        'resultId',
        'serverNow',
        'startedAt',
        'state',
      ].sort(),
    );
  });

  it("ASM-065: another student's running attempt is never returned, to nobody – not to the admin either", async () => {
    await startId('quiz-1', erik);
    expect((await mine()).body).toEqual([]);
    expect((await mine('state=in-progress', () => h.auth('carol', ['admin']))).body).toEqual([]);
    expect((await mine('state=in-progress', () => h.auth('alice', ['teacher']))).body).toEqual([]);
    expect((await mine('state=in-progress', erik)).body).toHaveLength(1);
  });

  it('ASM-065: an attempt past the tolerance is closed on reading and is not listed; a closed attempt is not listed', async () => {
    h.quizzes.put('quiz-2', { quiz: fullQuiz({ timeLimit: 60 }) });
    const expired = await startId('quiz-1');
    const alive = await startId('quiz-2');
    const submitted = await startId('quiz-1', erik);
    expect((await submit(submitted, [], erik)).status).toBe(201);
    h.clock.set('2026-01-15T10:15:15.001Z');
    const res = await mine();
    expect(res.body.map((a: { attemptId: string }) => a.attemptId)).toEqual([alive]);
    expect(await attempts().findOne({ _id: expired })).toMatchObject({ state: 'closed' });
    expect((await mine('state=in-progress', erik)).body).toEqual([]);
  });

  it('ASM-065/ASM-058: the attempt of a quiz the caller can no longer see (unpublished, deleted) is still listed', async () => {
    h.quizzes.put('quiz-2');
    const a = await startId('quiz-1');
    const b = await startId('quiz-2');
    h.quizzes.put('quiz-1', { state: 'draft' });
    h.quizzes.quizzes.get('quiz-2')!.deleted = true;
    const res = await mine();
    expect(res.body.map((x: { attemptId: string }) => x.attemptId).sort()).toEqual([a, b].sort());
  });

  it('ASM-065: size 1–20 (default 10) cuts the list; state is required and only in-progress (400 REQUEST_INVALID)', async () => {
    for (let i = 1; i <= 3; i++) {
      h.quizzes.put(`q-${i}`);
      await startId(`q-${i}`);
    }
    expect((await mine('state=in-progress&size=2')).body).toHaveLength(2);
    expect((await mine()).body).toHaveLength(3);
    for (const q of [
      '',
      'state=closed',
      'state=in-progress&size=0',
      'state=in-progress&size=21',
      'state=in-progress&size=x',
    ]) {
      const res = await mine(q);
      expect(res.status, q).toBe(400);
      expect(res.body.code).toBe('REQUEST_INVALID');
      expectProblem(res.body);
    }
  });

  it('ASM-065: /attempts/mine is not an attempt id; anonymous gets 401', async () => {
    await startId();
    // Served by listMyAttempts (its required `state` is missing → 400), not by getQuizAttempt (which would be 404).
    const byId = await getAttempt('mine');
    expect(byId.status).toBe(400);
    expect(byId.body.errors).toMatchObject([{ parameter: 'state' }]);
    expect((await h.http().get('/api/attempts/mine?state=in-progress')).status).toBe(401);
  });
});

// ------------------------------------------------------------------------------------------------------------ save

describe('saving answers (R48, ASM-047, ASM-054, ASM-057, R52)', () => {
  it('ASM-054: only a higher clientSeq is saved; a late lower one changes nothing; a reload continues from savedSeq', async () => {
    const id = await startId();
    const s5 = await save(id, 'q3', 5, { type: 'OPEN_TEXT', text: 'pět' });
    expect(s5.status).toBe(200);
    expect(s5.body).toMatchObject({ questionId: 'q3', savedSeq: 5, remainingSeconds: 900 });
    expectShape('AnswerSaved', s5.body);
    const late = await save(id, 'q3', 4, { type: 'OPEN_TEXT', text: 'čtyři' });
    expect(late.body.savedSeq).toBe(5);
    const same = await save(id, 'q3', 5, { type: 'OPEN_TEXT', text: 'znovu' });
    expect(same.body.savedSeq).toBe(5);
    const reload = await getAttempt(id);
    expect(reload.body.savedAnswers).toEqual([
      { questionId: 'q3', savedSeq: 5, answer: { type: 'OPEN_TEXT', text: 'pět' } },
    ]);
    expect((await save(id, 'q3', 6, { type: 'OPEN_TEXT', text: 'šest' })).body.savedSeq).toBe(6);
    expect((await attempts().findOne({ _id: id }))!.answers['q3']!.answer).toEqual({ type: 'OPEN_TEXT', text: 'šest' });
  });

  it('ASM-054 (#743): the response says whether what was sent is what is stored; a repeat counts as stored', async () => {
    const id = await startId();
    const stored = async (questionId: string, seq: number, answer: unknown) => {
      const res = await save(id, questionId, seq, answer);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expectShape('AnswerSaved', res.body);
      return res.body.stored as boolean;
    };
    const text = (t: string) => ({ type: 'OPEN_TEXT', text: t });
    expect(await stored('q3', 2, text('první'))).toBe(true);
    // The same request again (its response was lost, the offline queue after a reload, the other window with the same).
    expect(await stored('q3', 2, text('první'))).toBe(true);
    // What the check drops makes no difference.
    expect(await stored('q3', 2, { ...text('první'), extra: 1 })).toBe(true);
    expect((await save(id, 'q3', 2, text('první'))).body).not.toHaveProperty('storedAnswer');
    // Another answer under a number already taken, or a lower one: not stored, and the response says what is.
    expect(await stored('q3', 2, text('druhá'))).toBe(false);
    expect((await save(id, 'q3', 2, text('druhá'))).body).toMatchObject({ savedSeq: 2, storedAnswer: text('první') });
    expect(await stored('q3', 1, text('dřívější'))).toBe(false);
    // Objects are the same whatever the order of their keys.
    expect(await stored('q4', 1, { type: 'MATCHING', matches: { l1: 'r2', l2: 'r1' } })).toBe(true);
    expect(await stored('q4', 1, { matches: { l2: 'r1', l1: 'r2' }, type: 'MATCHING' })).toBe(true);
    // Two windows at once, the same number: exactly one is told that it was stored, and that one is.
    const both = await Promise.all(['a', 'b'].map((t) => stored('q3', 3, text(t))));
    expect(both.filter(Boolean)).toHaveLength(1);
    const doc = await attempts().findOne({ _id: id });
    expect(doc!.answers['q3']!.answer).toEqual(text(both[0] ? 'a' : 'b'));
  });

  it('ASM-052 (#250): clearing an answer stores it explicitly empty with its clientSeq – not counted, never resurrected by an older replay, graded unanswered', async () => {
    const id = await startId();
    expect((await save(id, 'q2', 1, { type: 'MULTIPLE_CHOICE', itemIds: ['o2-1'] })).status).toBe(200);
    await save(id, 'q4', 1, { type: 'MATCHING', matches: { l1: 'r2' } });
    await save(id, 'q5', 1, { type: 'ORDERING', order: ['i3', 'i1', 'i5', 'i2', 'i4'] });
    const cleared = await save(id, 'q2', 2, { type: 'MULTIPLE_CHOICE', itemIds: [] });
    expect(cleared.body.savedSeq).toBe(2);
    await save(id, 'q4', 2, { type: 'MATCHING', matches: {} });
    await save(id, 'q5', 2, { type: 'ORDERING', order: [] });
    await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: '\t ' });
    // the offline queue replays the older, ticked save: the cleared one keeps its higher clientSeq (ASM-054, ASM-062)
    expect((await save(id, 'q2', 1, { type: 'MULTIPLE_CHOICE', itemIds: ['o2-1'] })).body.savedSeq).toBe(2);
    const reload = await getAttempt(id);
    expect(reload.body.answeredCount).toBe(0);
    expect(reload.body.savedAnswers).toEqual([
      { questionId: 'q2', savedSeq: 2, answer: { type: 'MULTIPLE_CHOICE', itemIds: [] } },
      { questionId: 'q3', savedSeq: 1, answer: { type: 'OPEN_TEXT', text: '\t ' } },
      { questionId: 'q4', savedSeq: 2, answer: { type: 'MATCHING', matches: {} } },
      { questionId: 'q5', savedSeq: 2, answer: { type: 'ORDERING', order: [] } },
    ]);
    const state = await h
      .http()
      .get('/api/attempts?quizId=quiz-1')
      .set(await bart());
    expect(state.body.running).toMatchObject({ answeredCount: 0, questionCount: 6 });
    const res = await submit(id);
    expect(res.status).toBe(201);
    expect(res.body.items.map((i: { outcome: string }) => i.outcome)).toEqual(Array(6).fill('unanswered'));
    expect(res.body.items.every((i: { answer: unknown }) => i.answer === null)).toBe(true);
    expect(res.body.totalScore).toBe(0);
  });

  it('ASM-054 (S8): 20 parallel saves of one question keep the highest clientSeq', async () => {
    const id = await startId();
    const res = await Promise.all(
      Array.from({ length: 20 }, (_, i) => save(id, 'q3', i + 1, { type: 'OPEN_TEXT', text: `v${i + 1}` })),
    );
    expect(res.every((r) => r.status === 200)).toBe(true);
    const doc = await attempts().findOne({ _id: id });
    expect(doc!.answers['q3']).toMatchObject({ seq: 20, answer: { type: 'OPEN_TEXT', text: 'v20' } });
    expect(doc!.writeCount).toBeLessThanOrEqual(20);
  });

  it('ASM-057 (S7): unknown question, wrong type, foreign item, unknown letter, 1001 characters → 422 ANSWER_INVALID; nothing saved', async () => {
    const id = await startId();
    const cases: [string, unknown, Record<string, string>][] = [
      ['q-gone', { type: 'OPEN_TEXT', text: 'x' }, { parameter: 'questionId', code: 'QUESTION_UNKNOWN' }],
      ['toString', { type: 'OPEN_TEXT', text: 'x' }, { parameter: 'questionId', code: 'QUESTION_UNKNOWN' }],
      ['q1', { type: 'OPEN_TEXT', text: 'x' }, { pointer: '/answer/type', code: 'ANSWER_INVALID' }],
      ['q1', { type: 'SINGLE_CHOICE', itemId: 'o2-1' }, { pointer: '/answer/itemId', code: 'ANSWER_INVALID' }],
      ['q1', { type: 'SINGLE_CHOICE', itemId: null }, { pointer: '/answer/itemId', code: 'ANSWER_INVALID' }],
      [
        'q2',
        { type: 'MULTIPLE_CHOICE', itemIds: ['o2-1', 'o2-1'] },
        { pointer: '/answer/itemIds', code: 'ANSWER_INVALID' },
      ],
      [
        'q4',
        { type: 'MATCHING', matches: { __proto__: 'r1', l1: 'r9' } },
        { pointer: '/answer/matches', code: 'ANSWER_INVALID' },
      ],
      [
        'q5',
        { type: 'ORDERING', order: Array.from({ length: 21 }, () => 'i1') },
        { pointer: '/answer/order', code: 'ANSWER_INVALID' },
      ],
      ['q6', { type: 'TEXTURE_CLICK', letter: 'Q' }, { pointer: '/answer/letter', code: 'ANSWER_INVALID' }],
      ['q3', { type: 'OPEN_TEXT', text: 'x'.repeat(1001) }, { pointer: '/answer/text', code: 'ANSWER_INVALID' }],
    ];
    for (const [q, answer, error] of cases) {
      const res = await save(id, q, 1, answer);
      expect(res.status, `${q} ${JSON.stringify(answer)}`).toBe(422);
      expect(res.body.code).toBe('ANSWER_INVALID');
      expect(res.body.errors).toEqual([error]);
      // the refusal never names the expected value (ASM-057)
      expect(JSON.stringify(res.body)).not.toMatch(/o1-2|KANAREK|#ca1a1a/i);
    }
    expect((await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'x'.repeat(1000) })).status).toBe(200);
    const doc = await attempts().findOne({ _id: id });
    expect(Object.keys(doc!.answers)).toEqual(['q3']);
    // bad body shape is 400, not 422
    expect(
      (
        await h
          .http()
          .put(`/api/attempts/${id}/answers/q3`)
          .set(await bart())
          .send({ answer: {} })
      ).status,
    ).toBe(400);
  });

  it('S7: answers are stored as data – a text that looks like an operator stays a literal string', async () => {
    const id = await startId();
    expect((await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: '$writeCount' })).status).toBe(200);
    expect(
      (await save(id, 'q4', 1, { type: 'MATCHING', matches: { l1: 'r1' }, $set: { state: 'closed' } })).status,
    ).toBe(200);
    const doc = await attempts().findOne({ _id: id });
    expect(doc!.answers['q3']!.answer).toEqual({ type: 'OPEN_TEXT', text: '$writeCount' });
    expect(doc!.answers['q4']!.answer).toEqual({ type: 'MATCHING', matches: { l1: 'r1' } });
    expect(doc!.state).toBe('in-progress');
  });

  it('ASM-047: saved at deadline + 15 s, refused 1 ms later with 409 ATTEMPT_CLOSED naming the result (ASM-048)', async () => {
    const id = await startId();
    h.clock.set('2026-01-15T10:15:15.000Z');
    const edge = await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'včas' });
    expect(edge.status).toBe(200);
    expect(edge.body.remainingSeconds).toBe(0);
    h.clock.set('2026-01-15T10:15:15.001Z');
    const late = await save(id, 'q1', 1, { type: 'SINGLE_CHOICE', itemId: 'o1-2' });
    expect(late.status).toBe(409);
    expectProblem(late.body);
    const doc = await attempts().findOne({ _id: id });
    expect(doc).toMatchObject({ state: 'closed' });
    expect(late.body).toMatchObject({ code: 'ATTEMPT_CLOSED', params: { resultId: doc!.resultId } });
    const result = await results().findOne({ _id: doc!.resultId! });
    expect(result!.completion).toBe('expired');
    expect(result!.items.find((i) => i.questionId === 'q3')!.outcome).toBe('incorrect');
    expect(result!.items.find((i) => i.questionId === 'q1')!.outcome).toBe('unanswered');
  });

  it('R52 (main 30. 11.): at most 2000 accepted saves per attempt, then 422 ANSWER_INVALID / ATTEMPT_WRITE_LIMIT', async () => {
    const id = await startId();
    await attempts().updateOne({ _id: id }, { $set: { writeCount: 1999 } });
    expect((await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'a' })).status).toBe(200);
    const over = await save(id, 'q3', 2, { type: 'OPEN_TEXT', text: 'b' });
    expect(over.status).toBe(422);
    expect(over.body).toMatchObject({
      code: 'ANSWER_INVALID',
      errors: [{ pointer: '', code: 'ATTEMPT_WRITE_LIMIT', params: { max: 2000 } }],
    });
    // a repeat of what is saved still answers (nothing to write), and the submission is not capped
    expect((await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'a' })).status).toBe(200);
    expect((await submit(id, [{ questionId: 'q3', answer: { type: 'OPEN_TEXT', text: 'b' } }])).status).toBe(201);
  });

  it('R42: an answer save takes at most 16 KiB (413), the submission keeps the default limit', async () => {
    const id = await startId();
    const headers = { ...(await bart()), 'Content-Type': 'application/json' };
    const body = (n: number) => {
      const base = JSON.stringify({ clientSeq: 1, answer: { type: 'OPEN_TEXT', text: 'a' }, pad: '' });
      return base.replace('"pad":""', `"pad":"${'x'.repeat(n - base.length)}"`);
    };
    expect(
      (
        await h
          .http()
          .put(`/api/attempts/${id}/answers/q3`)
          .set(headers)
          .send(body(16 * 1024))
      ).status,
    ).toBe(200);
    expect(
      (
        await h
          .http()
          .put(`/api/attempts/${id}/answers/q3`)
          .set(headers)
          .send(body(16 * 1024 + 1))
      ).status,
    ).toBe(413);
    const big = JSON.stringify({
      answers: [{ questionId: 'q3', answer: { type: 'OPEN_TEXT', text: 'é'.repeat(1000) } }],
      pad: 'x'.repeat(40_000),
    });
    const res = await h
      .http()
      .post(`/api/attempts/${id}/submit`)
      .set({ ...headers, 'Idempotency-Key': 'big-submit-1' })
      .send(big);
    expect(res.status).toBe(201);
  });
});

// ---------------------------------------------------------------------------------------------------------- submit

describe('submission (ASM-013, ASM-018…021, ASM-041, R45)', () => {
  it('ASM-029/ASM-038: every type correct → 27/27, 100 %, Location, result in attempt order', async () => {
    const started = await start();
    const res = await submit(started.body.attemptId, correctAnswers(started.body));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.headers['location']).toBe(`/api/results/${res.body.id}`);
    expect(res.body).toMatchObject({
      quizId: 'quiz-1',
      attemptId: started.body.attemptId,
      attemptNumber: 1,
      userId: 'bart',
      name: 'Kvíz o mozku',
      chapterId: 'ch-1',
      chapterName: 'Mozek',
      completion: 'submitted',
      totalScore: 27,
      maxScore: 27,
      percentage: 100,
      showsCorrectAnswers: false,
    });
    expect(res.body.items.map((i: { questionId: string; outcome: string }) => [i.questionId, i.outcome])).toEqual(
      ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'].map((q) => [q, 'correct']),
    );
    expect(res.body).not.toHaveProperty('userName');
    expectShape('QuizResult', res.body);
    expect(await attempts().findOne({ _id: started.body.attemptId })).toMatchObject({
      state: 'submitted',
      resultId: res.body.id,
    });
  });

  it('R45 / NIT-9 / ASM-052: questions without a saved or submitted answer, or with an empty one, are unanswered (0 points, answer null)', async () => {
    const id = await startId();
    await save(id, 'q1', 1, { type: 'SINGLE_CHOICE', itemId: 'o1-2' });
    await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: ' ' });
    const res = await submit(id, [{ questionId: 'q2', answer: { type: 'MULTIPLE_CHOICE', itemIds: [] } }]);
    const outcome = Object.fromEntries(
      res.body.items.map((i: { questionId: string; outcome: string }) => [i.questionId, i.outcome]),
    );
    expect(outcome).toEqual({
      q1: 'correct',
      q2: 'unanswered',
      q3: 'unanswered',
      q4: 'unanswered',
      q5: 'unanswered',
      q6: 'unanswered',
    });
    expect(res.body.items.find((i: { questionId: string }) => i.questionId === 'q4').answer).toBeNull();
    expect(res.body).toMatchObject({ totalScore: 2, maxScore: 27 });
  });

  it('ASM-041: final answers override saved ones regardless of clientSeq; a question twice or an invalid answer is 422 and changes nothing', async () => {
    const id = await startId();
    await save(id, 'q1', 9, { type: 'SINGLE_CHOICE', itemId: 'o1-1' });
    const dup = await submit(id, [
      { questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'o1-2' } },
      { questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'o1-3' } },
    ]);
    expect(dup.status).toBe(422);
    expect(dup.body.errors).toEqual([{ pointer: '/answers/1/questionId', code: 'QUESTION_DUPLICATE' }]);
    const bad = await submit(id, [{ questionId: 'q3', answer: { type: 'OPEN_TEXT', text: 'x'.repeat(1001) } }]);
    expect(bad.body.errors).toEqual([{ pointer: '/answers/0/answer/text', code: 'ANSWER_INVALID' }]);
    const gone = await submit(id, [{ questionId: 'q-gone', answer: { type: 'OPEN_TEXT', text: 'x' } }]);
    expect(gone.body.errors).toEqual([{ pointer: '/answers/0/questionId', code: 'QUESTION_UNKNOWN' }]);
    expect(await attempts().findOne({ _id: id })).toMatchObject({ state: 'in-progress' });
    expect(await results().countDocuments({})).toBe(0);
    const ok = await submit(id, [{ questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'o1-2' } }]);
    expect(ok.status).toBe(201);
    expect(ok.body.items[0]).toMatchObject({
      questionId: 'q1',
      outcome: 'correct',
      answer: { type: 'SINGLE_CHOICE', itemId: 'o1-2' },
    });
  });

  it('ASM-020: a repeated submission (same or another key) returns the existing result (200), as a fresh view (R47)', async () => {
    const id = await startId();
    const first = await submit(id, [], undefined, 'same-key-123');
    expect(first.status).toBe(201);
    const replay = await submit(id, [], undefined, 'same-key-123');
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(first.body.id);
    expect(replay.headers['idempotent-replay']).toBeUndefined();
    expect(
      (await submit(id, [{ questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'o1-2' } }])).body,
    ).toMatchObject({
      id: first.body.id,
      totalScore: 0,
    });
    // R47 at display time: the teacher turns showing on after the submission – the replay shows the key now
    h.quizzes.quizzes.get('quiz-1')!.quiz = fullQuiz({ showCorrectAnswers: true });
    const fresh = await submit(id, [], undefined, 'same-key-123');
    expect(fresh.body.showsCorrectAnswers).toBe(true);
    expect(fresh.body.items[2].correctAnswer).toEqual({
      type: 'OPEN_TEXT',
      acceptableAnswers: [K, `${K} b`],
      exactMatch: false,
    });
    // nothing is kept under the key: the key never lands in the idempotency store
    expect(await h.t.db.collection(IDEMPOTENCY_COLLECTION).countDocuments({})).toBe(0);
    expect(await results().countDocuments({})).toBe(1);
  });

  it('AS-04: Idempotency-Key is required (400) and must have the contract format (400); nothing changes', async () => {
    const id = await startId();
    const none = await h
      .http()
      .post(`/api/attempts/${id}/submit`)
      .set(await bart())
      .send({ answers: [] });
    expect(none.status).toBe(400);
    expect(none.body.errors).toEqual([
      { pointer: '', code: 'IDEMPOTENCY_KEY_REQUIRED', params: { header: 'Idempotency-Key' } },
    ]);
    const bad = await submit(id, [], undefined, 'short');
    expect(bad.body.errors[0].code).toBe('IDEMPOTENCY_KEY_INVALID');
    expect(await attempts().findOne({ _id: id })).toMatchObject({ state: 'in-progress' });
  });

  it('ASM-047/ASM-018: submitted at deadline + 15 s; 1 ms later the result of the closed attempt (200, expired) from saved answers only', async () => {
    const a = await startId();
    h.clock.set('2026-01-15T10:15:15.000Z');
    const inTime = await submit(a, [{ questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'o1-2' } }]);
    expect(inTime.status).toBe(201);
    expect(inTime.body.completion).toBe('submitted');

    h.clock.set('2026-01-15T11:00:00.000Z');
    const b = await startId();
    await save(b, 'q3', 1, { type: 'OPEN_TEXT', text: 'kanarek-1' });
    h.clock.set('2026-01-15T11:15:15.001Z');
    const late = await submit(b, [{ questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'o1-2' } }]);
    expect(late.status).toBe(200);
    expect(late.body.completion).toBe('expired');
    expect(late.body.notCounted).toEqual(['q1']);
    const outcome = Object.fromEntries(
      late.body.items.map((i: { questionId: string; outcome: string }) => [i.questionId, i.outcome]),
    );
    expect(outcome).toMatchObject({ q1: 'unanswered', q3: 'correct' });
    expect(await attempts().findOne({ _id: b })).toMatchObject({ state: 'closed' });
  });

  it('ASM-097: a submission of an attempt another window handed in names its answers the result does not hold', async () => {
    const id = await startId();
    const open = (text: string) => ({ questionId: 'q3', answer: { type: 'OPEN_TEXT', text } });
    const many = (...itemIds: string[]) => ({ questionId: 'q2', answer: { type: 'MULTIPLE_CHOICE', itemIds } });
    const one = (itemId: string) => ({ questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId } });
    const first = await submit(id, [many('o2-3', 'o2-1'), open('  Femur ')]);
    expect(first.status).toBe(201);
    expect(first.body).not.toHaveProperty('notCounted');
    const other = await submit(id, [one('o1-2'), many('o2-1'), open('tibia')]);
    expect(other.status).toBe(200);
    expect(other.body).toMatchObject({ id: first.body.id, completion: 'submitted', notCounted: ['q1', 'q2', 'q3'] });
    expectShape('SubmittedResult', other.body);
    // The same answers written another way, an empty one, and one of a question that is not in the attempt.
    const same = await submit(id, [
      many('o2-1', 'o2-3'),
      open('Femur'),
      { questionId: 'q5', answer: { type: 'ORDERING', order: [] } },
      { questionId: 'q-gone', answer: { type: 'OPEN_TEXT', text: 'x' } },
    ]);
    expect(same.body.notCounted).toEqual([]);
    // Case may be scored (`exactMatch`), so it is another answer.
    expect((await submit(id, [open('femur')])).body.notCounted).toEqual(['q3']);
    // An answer that could not be counted anywhere is not in the result either.
    expect((await submit(id, [one('nowhere')])).body.notCounted).toEqual(['q1']);
  });

  it('ASM-019: an attempt without a limit can be submitted days later', async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ timeLimit: 0 }) });
    const id = await startId();
    h.clock.advance(3 * 24 * 3600_000);
    expect((await submit(id)).status).toBe(201);
  });

  it('ASM-021: a failed close leaves the attempt in progress with its answers; the next submission succeeds', async () => {
    const id = await startId();
    await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'mozek' });
    // a result row for this attempt makes the result insert fail inside the close transaction
    await results().insertOne({ _id: 'blocker', attemptId: id } as unknown as ResultDocument);
    const failed = await submit(id);
    expect(failed.status).toBe(500);
    expect(await attempts().findOne({ _id: id })).toMatchObject({
      state: 'in-progress',
      resultId: null,
      answers: { q3: { seq: 1 } },
    });
    await results().deleteOne({ _id: 'blocker' });
    expect((await submit(id)).status).toBe(201);
  });

  it('ASM-020 (S8): 20 parallel submissions → one result, one 201, the others 200 with the same id', async () => {
    const id = await startId();
    const res = await Promise.all(Array.from({ length: 20 }, () => submit(id)));
    expect(res.map((r) => r.status).sort((a, b) => a - b)).toEqual([...Array<number>(19).fill(200), 201]);
    expect(new Set(res.map((r) => r.body.id)).size).toBe(1);
    expect(await results().countDocuments({ attemptId: id })).toBe(1);
  });

  it('ASM-020/ASM-046 (S8): 20 parallel late submissions + the close job → exactly one result, attempt closed, nothing deleted', async () => {
    const id = await startId();
    await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'mozek' });
    h.clock.set('2026-01-15T10:15:16.000Z');
    const worker = h.worker();
    const [res] = await Promise.all([
      Promise.all(Array.from({ length: 20 }, () => submit(id))),
      worker.tick().then(() => worker.idle()),
    ]);
    expect(
      res.every((r) => r.status === 200),
      JSON.stringify(res.map((r) => [r.status, r.body.code])),
    ).toBe(true);
    expect(await results().countDocuments({ attemptId: id })).toBe(1);
    expect(await attempts().findOne({ _id: id })).toMatchObject({ state: 'closed', answers: { q3: { seq: 1 } } });
  });
});

// ----------------------------------------------------------------------------------------------------------- close

describe('close after the deadline (ASM-048, ASM-008)', () => {
  it('ASM-048: the close job closes the attempt from 4 of 6 saved answers → 2 unanswered; the attempt is never deleted (ASM-008)', async () => {
    const started = await start();
    const id = started.body.attemptId as string;
    const right = correctAnswers(started.body);
    for (const a of right.slice(0, 4)) expect((await save(id, a.questionId, 1, a.answer)).status).toBe(200);
    h.clock.set('2026-01-15T10:15:15.001Z');
    await h.worker().tick();
    await h.worker().idle();
    const doc = await attempts().findOne({ _id: id });
    expect(doc).toMatchObject({ state: 'closed', endedAt: new Date('2026-01-15T10:15:15.001Z') });
    const result = await results().findOne({ attemptId: id });
    expect(result!.completion).toBe('expired');
    expect(result!.items.map((i) => i.outcome)).toEqual([
      'correct',
      'correct',
      'correct',
      'correct',
      'unanswered',
      'unanswered',
    ]);
    expect(result!.totalScore).toBe(14);
    // the attempt and its answers remain
    expect(Object.keys(doc!.answers).sort()).toEqual(['q1', 'q2', 'q3', 'q4']);
    // a job delivered again finds it closed and does nothing
    await h.t.db
      .collection(JOBS_COLLECTION)
      .updateMany({}, { $set: { state: 'queued', runAt: new Date(0), attempts: 0 } });
    await h.worker().tick();
    await h.worker().idle();
    expect(await results().countDocuments({ attemptId: id })).toBe(1);
  });

  it('ASM-047: a job that runs before deadline + tolerance (another clock) leaves the attempt open and comes back', async () => {
    const id = await startId();
    h.clock.set('2026-01-15T10:15:15.000Z');
    await h.worker().tick();
    await h.worker().idle();
    expect(await attempts().findOne({ _id: id })).toMatchObject({ state: 'in-progress' });
    expect(await h.t.db.collection(JOBS_COLLECTION).countDocuments({ kind: ATTEMPT_CLOSE_JOB, state: 'queued' })).toBe(
      1,
    );
    h.clock.set('2026-01-15T10:15:15.001Z');
    await h.worker().tick();
    await h.worker().idle();
    expect(await attempts().findOne({ _id: id })).toMatchObject({ state: 'closed' });
  });

  it('ASM-048: reading the attempt after the tolerance closes it and shows the result id', async () => {
    const id = await startId();
    h.clock.set('2026-01-15T10:20:00.000Z');
    const res = await getAttempt(id);
    expect(res.body).toMatchObject({ state: 'closed', remainingSeconds: 0 });
    expect(res.body.resultId).toEqual(expect.any(String));
    expectShape('Attempt', res.body);
  });
});

// ------------------------------------------------------------------------------------- time passing mid-request

describe('the deadline passes during a request (R44, DEVCR-M3-5 NIT-1)', () => {
  // Each read of the scripted clock takes the next instant: the request starts within the tolerance and its later
  // reads are past it. The write decides on its own reading, never on an earlier one of the same request.
  it('ASM-047: a save that was in time at the lazy check but past the tolerance at its write is refused (409 + resultId)', async () => {
    const id = await startId();
    h.clock.reads('2026-01-15T10:15:15.000Z', '2026-01-15T10:15:15.001Z');
    const res = await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'pozdě' });
    expect(res.status).toBe(409);
    const doc = await attempts().findOne({ _id: id });
    expect(doc).toMatchObject({ state: 'closed', answers: {} });
    expect(res.body).toMatchObject({ code: 'ATTEMPT_CLOSED', params: { resultId: doc!.resultId } });
  });

  it('ASM-018: a submission past the tolerance when its close transaction reads the clock closes as expired (200) without its answers', async () => {
    const id = await startId();
    await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'kanarek-1' });
    h.clock.reads('2026-01-15T10:15:15.000Z', '2026-01-15T10:15:15.001Z');
    const res = await submit(id, [{ questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'o1-2' } }]);
    expect(res.status).toBe(200);
    expect(res.headers['location']).toBeUndefined();
    expect(res.body.completion).toBe('expired');
    const outcome = Object.fromEntries(
      res.body.items.map((i: { questionId: string; outcome: string }) => [i.questionId, i.outcome]),
    );
    expect(outcome).toMatchObject({ q1: 'unanswered', q3: 'correct' });
    expect(await attempts().findOne({ _id: id })).toMatchObject({ state: 'closed' });
  });

  it('ASM-048: a close decides on its own reading – a lazy close whose transaction finds the attempt still in time closes nothing', async () => {
    const id = await startId();
    // another clock: the caller saw it expired, the close transaction sees it within the tolerance
    h.clock.reads('2026-01-15T10:15:15.001Z', '2026-01-15T10:15:15.000Z');
    const res = await getAttempt(id);
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('in-progress');
    expect(await attempts().findOne({ _id: id })).toMatchObject({ state: 'in-progress', resultId: null });
    expect(await results().countDocuments({})).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------- foreign attempts

describe('foreign attempts (ASM-017, S6)', () => {
  it("ASM-017: someone else's attempt is 404 for a student, a teacher and the admin – read, save, submit", async () => {
    const id = await startId();
    for (const who of [
      () => h.auth('bert', ['student']),
      () => h.auth('alice', ['teacher']),
      () => h.auth('carol', ['admin']),
    ]) {
      expect((await getAttempt(id, who)).status).toBe(404);
      expect((await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'x' }, who)).status).toBe(404);
      expect((await submit(id, [], who)).status).toBe(404);
    }
    expect((await getAttempt('no-such-attempt')).status).toBe(404);
    expect(await attempts().findOne({ _id: id })).toMatchObject({ state: 'in-progress', answers: {} });
  });
});

// ---------------------------------------------------------------------------------------------------- canary (S1)

describe('the answer key never reaches a student before R47 allows it (S1, ASM-056, canary)', () => {
  const KEY_FIELDS =
    /"(key|correctItemId|correctItemIds|correctOrder|correctMatches|acceptableAnswers|exactMatch|areaColor|areaColors|areaId|areas|textureAreas|correctAnswer|plan|snapshot|explanation|csvContent|areaNames)"/;

  it('S1: start, state, read, save, submit, result, summary and lists carry neither the canary nor key fields; the correct colour only as one letter', async () => {
    const bodies: unknown[] = [];
    const started = await start();
    bodies.push(started.body);
    const id = started.body.attemptId as string;
    const krk = letterFor(started.body, AREAS[1]!.color); // a wrong pick, so its name isn't the key's
    bodies.push((await start()).body);
    bodies.push(
      (
        await h
          .http()
          .get('/api/attempts?quizId=quiz-1')
          .set(await bart())
      ).body,
    );
    bodies.push((await getAttempt(id)).body);
    bodies.push((await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'mozek' })).body);
    bodies.push((await save(id, 'q6', 1, { type: 'TEXTURE_CLICK', letter: krk })).body);
    bodies.push((await save(id, 'q1', 1, { type: 'OPEN_TEXT', text: 'x' })).body);
    const done = await submit(id, [{ questionId: 'q5', answer: { type: 'ORDERING', order: ['i1'] } }]);
    bodies.push(done.body);
    bodies.push((await submit(id)).body);
    bodies.push(
      (
        await h
          .http()
          .get(`/api/results/${done.body.id}`)
          .set(await bart())
      ).body,
    );
    bodies.push(
      (
        await h
          .http()
          .get(`/api/results/${done.body.id}/summary`)
          .set(await bart())
      ).body,
    );
    bodies.push(
      (
        await h
          .http()
          .get('/api/results')
          .set(await bart())
      ).body,
    );
    bodies.push(
      (
        await h
          .http()
          .get('/api/results?latestPerQuiz=true')
          .set(await bart())
      ).body,
    );
    bodies.push((await getAttempt(id)).body);
    for (const body of bodies) {
      const json = JSON.stringify(body);
      expect(json).not.toMatch(/kanarek/i);
      expect(json).not.toMatch(KEY_FIELDS);
    }
    // the correct area's colour appears only as one of the letters of q6 (all areas are listed, R50), never alone
    for (const body of [started.body, done.body]) {
      const json = JSON.stringify(body);
      expect(json.split(AREA).length - 1).toBe(1);
      expect(json).toMatch(new RegExp(`\\{"letter":"[A-Z]+","color":"${AREA}"\\}`));
    }
    // R50 / PV-6: area ids and names never reach the student (letters are {letter, color} only)
    // (the result names only the area the student answered with, ASM-071)
    const ownNameOut = {
      ...done.body,
      items: done.body.items.map(({ answerAreaName: _, ...rest }: Record<string, unknown>) => rest),
    };
    for (const body of [started.body, ownNameOut]) expect(JSON.stringify(body)).not.toMatch(/area-|Lalok|Krk|"Nos"/);
    expect(done.body.items.find((i: { questionId: string }) => i.questionId === 'q6').answerAreaName).toBe('Krk');
    expect(JSON.stringify(done.body)).not.toMatch(/area-|Lalok|"Nos"/);
    // S3: the attempt model is files and version only
    const q6 = started.body.questions.find((q: { questionId: string }) => q.questionId === 'q6');
    expect(q6.model).toEqual({
      modelId: 'm1',
      version: 3,
      fileId: 'f1',
      textures: [{ textureId: 't1', textureFileId: 'tf1', isPrimary: true }],
    });
    expect(q6.textureId).toBe('t1');
    expect(q6.letters.map((l: { letter: string }) => l.letter)).toEqual(['A', 'B', 'C']);
  });

  it("S1/R47: with showing on, the key appears only inside correctAnswer of the closed attempt's result", async () => {
    h.quizzes.put('quiz-1', { quiz: fullQuiz({ showCorrectAnswers: true }) });
    const started = await start();
    expect(JSON.stringify(started.body)).not.toMatch(/kanarek/i);
    const done = await submit(started.body.attemptId);
    const detail = (
      await h
        .http()
        .get(`/api/results/${done.body.id}`)
        .set(await bart())
    ).body;
    for (const body of [done.body, detail]) {
      expect(body.showsCorrectAnswers).toBe(true);
      expect(JSON.stringify(body)).toMatch(/KANAREK-1/);
      const stripped = {
        ...body,
        items: body.items.map(({ correctAnswer: _, answerAreaName: __, ...rest }: Record<string, unknown>) => rest),
      };
      expect(JSON.stringify(stripped)).not.toMatch(/kanarek/i);
      expect(body.items.find((i: { questionId: string }) => i.questionId === 'q6').correctAnswer).toEqual({
        type: 'TEXTURE_CLICK',
        letter: letterFor(started.body),
        areaName: 'Lalok',
      });
      // ASM-071: the correct area's name is a part of the revealed key; outside it only the student's own answer is
      // named (`answerAreaName`); the id is nowhere at all
      expect(JSON.stringify(stripped)).not.toMatch(/Lalok|areaName/);
      expect(JSON.stringify(body)).not.toMatch(/area-|Krk|Nos"/);
    }
    const summary = (
      await h
        .http()
        .get(`/api/results/${done.body.id}/summary`)
        .set(await bart())
    ).body;
    expect(JSON.stringify(summary)).not.toMatch(/kanarek|"correctAnswer"/i);
  });
});

// ------------------------------------------------------------------------------------------------------- logs (S11)

describe('logs (S11, AUD-003)', () => {
  it('S11: request logs and audit records of saves and submissions carry no answers and no key', async () => {
    const started = await start();
    const id = started.body.attemptId as string;
    await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'ODPOVED-XYZ-1' });
    await submit(id, [
      { questionId: 'q5', answer: { type: 'ORDERING', order: ['i5', 'i4'] } },
      { questionId: 'q1', answer: { type: 'SINGLE_CHOICE', itemId: 'o1-3' } },
    ]);
    await save(id, 'q2', 2, { type: 'OPEN_TEXT', text: 'ODPOVED-XYZ-2' });
    const raw = h.log.raw();
    expect(raw).toMatch(/audit submit success/);
    expect(raw).not.toMatch(/ODPOVED-XYZ|kanarek|o1-3|"i5"|#ca1a1a/i);
  });
});
