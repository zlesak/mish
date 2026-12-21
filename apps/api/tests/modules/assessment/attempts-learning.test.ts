// Learning events of attempts end to end on a Testcontainers Mongo replica set (ADR 0008 R72, R79; ASM-066,
// AN-001, AN-007, AN-012…AN-014): `attempted` once per new attempt, exactly one `completed` per attempt whichever close
// wins, in the transaction of the business write, only for learners, nothing with collection off, no subject or
// attempt id anywhere in the outbox.
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import {
  IDEMPOTENCY_COLLECTION,
  JobQueue,
  JOBS_COLLECTION,
  learnerKey,
  LearningEventPublisher,
  OUTBOX_COLLECTION,
  type LearningEventData,
  type OutboxDocument,
} from '@mish/service-kit';
import {
  ATTEMPTS_COLLECTION,
  RESULTS_COLLECTION,
  type AttemptDocument,
  type ResultDocument,
} from '../../../src/modules/assessment/attempt';
import {
  AREA_ID,
  correctAnswers,
  K,
  learningSwitch,
  startHarness,
  TEST_LEARNER_KEY,
  type Harness,
} from './harness.fixture';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), { captureLogger, createTestIssuer, testConfig, testDatabase });
});
afterAll(async () => {
  learningSwitch.collect = false;
  await h.close();
});
beforeEach(async () => {
  for (const c of [
    ATTEMPTS_COLLECTION,
    RESULTS_COLLECTION,
    JOBS_COLLECTION,
    IDEMPOTENCY_COLLECTION,
    OUTBOX_COLLECTION,
  ]) {
    await h.t.db.collection(c).deleteMany({});
  }
  vi.restoreAllMocks();
  learningSwitch.collect = true;
  h.quizzes.quizzes.clear();
  h.quizzes.put('quiz-1');
  h.clock.set('2026-01-15T10:00:00.000Z');
});

const BART_KEY = learnerKey('bart', TEST_LEARNER_KEY);
const bart = () => h.auth('bart', ['student']);
const attempts = () => h.t.db.collection<AttemptDocument>(ATTEMPTS_COLLECTION);
const results = () => h.t.db.collection<ResultDocument>(RESULTS_COLLECTION);
const outbox = () => h.t.db.collection<OutboxDocument>(OUTBOX_COLLECTION);

async function learning(verb?: LearningEventData['v']): Promise<(OutboxDocument & { data: LearningEventData })[]> {
  const docs = await outbox()
    .find({ 'envelope.type': 'LearningEventRecorded', ...(verb === undefined ? {} : { 'envelope.data.v': verb }) })
    .toArray();
  return docs.map((d) => ({ ...d, data: d.envelope.data as LearningEventData }));
}

async function start(who = bart) {
  return h
    .http()
    .post('/api/attempts')
    .set(await who())
    .send({ quizId: 'quiz-1' });
}
async function startBody(who = bart) {
  const res = await start(who);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as {
    attemptId: string;
    questions: { questionId: string; letters?: { letter: string; color: string }[] }[];
  };
}
async function save(id: string, questionId: string, clientSeq: number, answer: unknown, who = bart) {
  return h
    .http()
    .put(`/api/attempts/${id}/answers/${questionId}`)
    .set(await who())
    .send({ clientSeq, answer });
}
let keys = 0;
async function submit(id: string, answers: unknown[] = [], who = bart) {
  return h
    .http()
    .post(`/api/attempts/${id}/submit`)
    .set({ ...(await who()), 'Idempotency-Key': `learning-key-${++keys}` })
    .send({ answers });
}

describe('attempted (ASM-066)', () => {
  it('ASM-066: a new attempt → one attempted quiz with its number; resuming it (200) adds nothing', async () => {
    const { attemptId } = await startBody();
    expect((await start()).status).toBe(200);
    const events = await learning();
    expect(events).toHaveLength(1);
    expect(events[0]!.data).toMatchObject({
      k: BART_KEY,
      v: 'attempted',
      o: { t: 'quiz', id: 'quiz-1' },
      c: { quizId: 'quiz-1', chapterId: 'ch-1', attempt: 1, src: 'server', rel: 'test' },
      ts: new Date('2026-01-15T10:00:00.000Z'),
    });
    expect(events[0]!.envelope.aggregate).toEqual({ type: 'learner', id: BART_KEY });
    // AN-001/AN-002: neither the subject nor the attempt id anywhere in the outbox record
    const json = JSON.stringify(events[0]);
    expect(json).not.toContain('bart');
    expect(json).not.toContain(attemptId);
    // the second attempt is number 2
    await submit(attemptId);
    await startBody();
    expect((await learning('attempted')).map((e) => e.data.c.attempt).sort()).toEqual([1, 2]);
  });

  it('AN-014: the start fails after its event was written (the close job cannot be queued) → neither attempt nor event', async () => {
    vi.spyOn(h.app.get(JobQueue), 'enqueue').mockRejectedValueOnce(new Error('injected: queue down'));
    expect((await start()).status).toBe(500);
    expect(await attempts().countDocuments()).toBe(0);
    expect(await learning()).toHaveLength(0);
    // and the next start works and records once
    await startBody();
    expect(await learning()).toHaveLength(1);
  });
});

describe('completed (ASM-066, AN-013)', () => {
  it('AN-013: a submission → exactly one completed with every question in closed tokens; a repeated submission adds nothing', async () => {
    const started = await startBody();
    const id = started.attemptId;
    const right = correctAnswers(started);
    for (const a of right.slice(0, 3)) expect((await save(id, a.questionId, 1, a.answer)).status).toBe(200);
    h.clock.set('2026-01-15T10:02:00.000Z');
    const done = await submit(id, right.slice(3));
    expect(done.status).toBe(201);
    expect((await submit(id)).status).toBe(200);
    const completed = await learning('completed');
    expect(completed).toHaveLength(1);
    const data = completed[0]!.data;
    expect(data).toMatchObject({
      k: BART_KEY,
      o: { t: 'quiz', id: 'quiz-1' },
      r: { completion: 'submitted', score: 1, durationMs: 120_000 },
      c: { quizId: 'quiz-1', chapterId: 'ch-1', attempt: 1, src: 'server' },
      ts: new Date('2026-01-15T10:02:00.000Z'),
    });
    expect(data.r!.q!.map((q) => [q.id, q.o, q.off === true])).toEqual([
      ['q1', 'correct', false],
      ['q2', 'correct', false],
      ['q3', 'correct', false],
      ['q4', 'correct', true], // came with the submission (R79)
      ['q5', 'correct', true],
      ['q6', 'correct', true],
    ]);
    expect(data.r!.q![5]).toMatchObject({ resp: [AREA_ID], key: [AREA_ID] });
    // the open answer: neither the student's text nor the acceptable answers (AN-002)
    expect(data.r!.q![2]).toEqual({ id: 'q3', o: 'correct', lastMs: 0 });
    const json = JSON.stringify(completed[0]);
    for (const banned of ['bart', 'Bart', id, done.body.id as string, K, 'kanarek']) expect(json).not.toContain(banned);
  });

  it('AN-013 (S8): 20 parallel late submissions + the close job → exactly one completed (expired)', async () => {
    const { attemptId: id } = await startBody();
    await save(id, 'q3', 1, { type: 'OPEN_TEXT', text: 'mozek' });
    h.clock.set('2026-01-15T10:15:16.000Z');
    const worker = h.worker();
    await Promise.all([
      Promise.all(Array.from({ length: 20 }, () => submit(id))),
      worker.tick().then(() => worker.idle()),
    ]);
    expect(await results().countDocuments({ attemptId: id })).toBe(1);
    const completed = await learning('completed');
    expect(completed).toHaveLength(1);
    expect(completed[0]!.data.r).toMatchObject({ completion: 'expired' });
  });

  it('AN-013 (S8): 20 parallel submissions in time → exactly one completed (submitted)', async () => {
    const { attemptId: id } = await startBody();
    await Promise.all(Array.from({ length: 20 }, () => submit(id)));
    const completed = await learning('completed');
    expect(completed).toHaveLength(1);
    expect(completed[0]!.data.r).toMatchObject({ completion: 'submitted', score: 0 });
  });

  it('AN-013: the close job and a lazy close each emit one completed; a job delivered again adds nothing', async () => {
    const a = await startBody();
    await save(a.attemptId, 'q1', 1, { type: 'SINGLE_CHOICE', itemId: 'o1-2' });
    h.clock.set('2026-01-15T10:15:15.001Z');
    await h.worker().tick();
    await h.worker().idle();
    await h.t.db
      .collection(JOBS_COLLECTION)
      .updateMany({}, { $set: { state: 'queued', runAt: new Date(0), attempts: 0 } });
    await h.worker().tick();
    await h.worker().idle();
    let completed = await learning('completed');
    expect(completed).toHaveLength(1);
    expect(completed[0]!.data.r).toMatchObject({ completion: 'expired', durationMs: 915_001 });
    expect(completed[0]!.data.r!.q![0]).toMatchObject({ id: 'q1', o: 'correct', lastMs: 0 });

    // lazy close on reading the state of a second attempt, no job
    h.clock.set('2026-01-15T11:00:00.000Z');
    await startBody();
    await h.t.db.collection(JOBS_COLLECTION).deleteMany({});
    h.clock.set('2026-01-15T11:15:15.001Z');
    expect(
      (
        await h
          .http()
          .get('/api/attempts?quizId=quiz-1')
          .set(await bart())
      ).status,
    ).toBe(200);
    completed = await learning('completed');
    expect(completed.map((e) => e.data.c.attempt).sort()).toEqual([1, 2]);
  });

  it('AN-014: the result insert fails after the completed was written → no event in the outbox; the next submission emits one', async () => {
    const { attemptId: id } = await startBody();
    const record = vi.spyOn(h.app.get(LearningEventPublisher), 'record');
    await results().insertOne({ _id: 'blocker', attemptId: id } as unknown as ResultDocument);
    expect((await submit(id)).status).toBe(500);
    // the event was written in the transaction (the publisher got to the outbox) and went with the rollback
    expect(record.mock.calls.some(([, input]) => input.v === 'completed')).toBe(true);
    expect(await learning('completed')).toHaveLength(0);
    expect(await attempts().findOne({ _id: id })).toMatchObject({ state: 'in-progress' });
    await results().deleteOne({ _id: 'blocker' });
    expect((await submit(id)).status).toBe(201);
    expect(await learning('completed')).toHaveLength(1);
  });

  it('R79: an answer saved after the deadline (inside the tolerance) is off; one saved in time is not', async () => {
    const { attemptId: id } = await startBody();
    h.clock.set('2026-01-15T10:05:00.000Z');
    await save(id, 'q1', 1, { type: 'SINGLE_CHOICE', itemId: 'o1-2' });
    h.clock.set('2026-01-15T10:15:10.000Z');
    expect((await save(id, 'q2', 1, { type: 'MULTIPLE_CHOICE', itemIds: ['o2-1'] })).status).toBe(200);
    expect((await submit(id)).status).toBe(201);
    const q = (await learning('completed'))[0]!.data.r!.q!;
    expect(q[0]).toMatchObject({ id: 'q1', lastMs: 300_000 });
    expect(q[0]!.off).toBeUndefined();
    expect(q[1]).toMatchObject({ id: 'q2', lastMs: 910_000, off: true });
  });
});

describe('who and when (AN-007, AN-012)', () => {
  it('AN-007: with analytics.collect off nothing is emitted – start, save, submit, close job', async () => {
    learningSwitch.collect = false;
    const { attemptId: a } = await startBody();
    await save(a, 'q1', 1, { type: 'SINGLE_CHOICE', itemId: 'o1-2' });
    expect((await submit(a)).status).toBe(201);
    await startBody();
    h.clock.set('2026-01-15T10:15:15.001Z');
    await h.worker().tick();
    await h.worker().idle();
    expect(await results().countDocuments()).toBe(2);
    expect(await outbox().countDocuments()).toBe(0);
  });

  it('AN-012: a teacher or an admin taking a quiz emits nothing – neither at the start nor at any close', async () => {
    for (const who of [
      () => h.auth('alice', ['teacher']),
      () => h.auth('dana', ['student', 'teacher']),
      () => h.auth('carol', ['student', 'admin']),
    ]) {
      const { attemptId } = await startBody(who);
      expect((await submit(attemptId, [], who)).status).toBe(201);
    }
    // and the close job of a teacher's attempt
    const { attemptId: late } = await startBody(() => h.auth('alice', ['teacher']));
    h.clock.set('2026-01-15T10:15:15.001Z');
    await h.worker().tick();
    await h.worker().idle();
    expect(await attempts().findOne({ _id: late })).toMatchObject({ state: 'closed' });
    expect(await learning()).toHaveLength(0);
    // #383: the same mark goes to the result, so the overview leaves all four out – the close job's result too.
    const marks = await h.t.db.collection<ResultDocument>(RESULTS_COLLECTION).find({}).toArray();
    expect(marks.map((r) => r.learner)).toEqual([false, false, false, false]);
  });

  it('AN-012: the mark is taken at the start – a close job (no principal) of a student attempt emits, of a missing mark not', async () => {
    const { attemptId: student } = await startBody();
    const { attemptId: legacy } = await startBody(() => h.auth('erik', ['student']));
    await attempts().updateOne({ _id: legacy }, { $unset: { learner: '' } });
    h.clock.set('2026-01-15T10:15:15.001Z');
    await h.worker().tick();
    await h.worker().idle();
    const completed = await learning('completed');
    expect(completed).toHaveLength(1);
    expect(completed[0]!.data.k).toBe(BART_KEY);
    expect(await attempts().findOne({ _id: student })).toMatchObject({ state: 'closed' });
    // #383: the results carry the attempt's mark; a missing mark is written as false (not a student's result).
    const results = h.t.db.collection<ResultDocument>(RESULTS_COLLECTION);
    expect(await results.findOne({ attemptId: student })).toMatchObject({ learner: true });
    expect(await results.findOne({ attemptId: legacy })).toMatchObject({ learner: false });
  });
});
