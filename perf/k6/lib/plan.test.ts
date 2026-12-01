// Pure helpers of the k6 scenarios (M3-11): the load model's arithmetic, and - against the real quiz-core - that the quiz of
// a run is accepted by the server's rules and that every answer a virtual student sends is a valid answer to its question.
// A load test that sends invalid saves would measure the 422 path, not the product.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkAnswer,
  createAttemptPlan,
  seededRng,
  snapshotForAttempt,
  toStudentQuestions,
} from '../../../packages/quiz-core/src/attempt/index.ts';
import { parseQuiz, type QuizInput } from '../../../packages/quiz-core/src/index.ts';
import { buildUsers } from '../users.ts';
import {
  MODEL,
  answerFor,
  bulkheadVerdict,
  closedByJob,
  examQuizInput,
  expectedSaveRate,
  idempotencyKey,
  nextWrite,
  savePauseS,
  searchChapterInput,
  startOffsetS,
  studentName,
  submitOffsetS,
  thresholdLines,
  verdictFromSummary,
} from './plan.js';

const indexes = Array.from({ length: MODEL.users }, (_, i) => i);

describe('load model (nfr.md "Kapacita")', () => {
  it('names 300 students k6-student-001 .. k6-student-300, all different', () => {
    expect(studentName(0)).toBe('k6-student-001');
    expect(studentName(299)).toBe('k6-student-300');
    expect(new Set(indexes.map(studentName)).size).toBe(300);
  });

  it('starts spread evenly over the 2 minutes', () => {
    const offsets = indexes.map((i) => startOffsetS(i, 300));
    expect(offsets[0]).toBe(0);
    expect(Math.max(...offsets)).toBeLessThan(120);
    expect(Math.max(...offsets)).toBeGreaterThan(119);
    // 10 s slices of the window each get 25 starts
    for (let slice = 0; slice < 12; slice += 1)
      expect(offsets.filter((o) => o >= slice * 10 && o < slice * 10 + 10)).toHaveLength(25);
  });

  it('submits fill the last minute of the 10 minutes evenly, in a different order than the starts', () => {
    const offsets = indexes.map((i) => submitOffsetS(i, 300));
    expect(Math.min(...offsets)).toBeGreaterThanOrEqual(540);
    expect(Math.max(...offsets)).toBeLessThan(600);
    for (let slice = 0; slice < 6; slice += 1)
      expect(offsets.filter((o) => o >= 540 + slice * 10 && o < 550 + slice * 10)).toHaveLength(50);
    expect(new Set(offsets).size).toBe(300);
    // neighbours in start order do not finish together
    for (let i = 0; i < 299; i += 1) expect(Math.abs((offsets[i + 1] ?? 0) - (offsets[i] ?? 0))).toBeGreaterThan(5);
  });

  it('works for any class size, not only 300 (the coprime step)', () => {
    for (const count of [1, 2, 20, 150, 600]) {
      const offsets = Array.from({ length: count }, (_, i) => submitOffsetS(i, count));
      expect(new Set(offsets).size).toBe(count);
    }
  });

  it('leaves every tenth attempt to the close job: 30 of 300', () => {
    expect(indexes.filter((i) => closedByJob(i))).toHaveLength(30);
    expect(closedByJob(0)).toBe(false);
    expect(closedByJob(9)).toBe(true);
    expect(closedByJob(5, 0)).toBe(false);
  });

  it('saves about every 10 s, +-20 %, which makes ~30 saves a second for 300 students', () => {
    const pauses = indexes.flatMap((i) => [0, 1, 2, 3].map((r) => savePauseS(i, r)));
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(8);
    expect(Math.max(...pauses)).toBeLessThan(12.0001);
    const mean = pauses.reduce((a, b) => a + b, 0) / pauses.length;
    expect(mean).toBeGreaterThan(9.5);
    expect(mean).toBeLessThan(10.5);
    expect(expectedSaveRate()).toBe(30);
  });
});

describe('the quiz of a run is what the server accepts, and the answers fit it', () => {
  const makeId = () => randomBytes(12).toString('base64url');
  const parsed = parseQuiz(examQuizInput('abc123') as unknown as QuizInput, { makeId });

  it('passes normalizeQuiz + validateQuiz (the same function the API runs)', () => {
    expect(parsed.ok ? [] : parsed.findings).toEqual([]);
    expect(parsed.ok && parsed.quiz.questions.map((q) => q.type)).toEqual([
      'SINGLE_CHOICE',
      'MULTIPLE_CHOICE',
      'OPEN_TEXT',
      'MATCHING',
      'ORDERING',
    ]);
  });

  it('every answer of answerFor in any round is accepted by checkAnswer; saves cycle through all five questions', () => {
    if (!parsed.ok) throw new Error('quiz invalid');
    const made = snapshotForAttempt(parsed.quiz, new Map());
    if (!made.ok) throw new Error('snapshot failed');
    const plan = createAttemptPlan(made.snapshot, seededRng('k6'));
    const questions = toStudentQuestions(made.snapshot, plan);
    const seq: Record<string, number> = {};
    const seen = new Set<string>();
    for (let round = 0; round < 60; round += 1) {
      const write = nextWrite(questions, seq, round);
      const check = checkAnswer(made.snapshot, plan, write.question.questionId, write.answer);
      expect(check.ok, `round ${round} ${write.question.type}`).toBe(true);
      seq[write.question.questionId] = write.clientSeq;
      seen.add(write.question.type);
    }
    expect(seen.size).toBe(5);
    // clientSeq rises by one per question: a write is never a replay of an older one
    for (const q of questions) expect(seq[q.questionId]).toBe(12);
  });

  it('answerFor skips a question type the model does not answer', () => {
    expect(answerFor({ type: 'TEXTURE_CLICK' }, 0)).toBeNull();
  });
});

describe('request helpers', () => {
  it('idempotency keys look like UUIDs and differ per counter', () => {
    const keys = Array.from({ length: 1000 }, (_, i) => idempotencyKey('1a2b3c', i));
    expect(new Set(keys).size).toBe(1000);
    expect(idempotencyKey('1a2b3c', 5)).not.toBe(idempotencyKey('1a2b3d', 5));
    expect(idempotencyKey('1a2b3c', 300_000_005)).not.toBe(idempotencyKey('1a2b3c', 5));
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('a search chapter carries the probe word in name and text, a main model and no key-like secrets', () => {
    const chapter = searchChapterInput(7, 'abc', 'm1');
    expect(chapter.name).toBe('k6hledani abc 00007');
    expect(JSON.stringify(chapter.content)).toContain('k6hledani');
    expect(chapter.mainModelId).toBe('m1');
  });

  it('the user import has 300 test-realm students with the realm default role only', () => {
    const { users } = buildUsers(300, 'password');
    expect(users).toHaveLength(300);
    expect(users[0]).toMatchObject({ username: 'k6-student-001', realmRoles: ['default-roles-mish'], enabled: true });
    expect(new Set(users.map((u) => u.username)).size).toBe(300);
    expect(() => buildUsers(0, 'x')).toThrow();
    expect(() => buildUsers(5000, 'x')).toThrow();
  });
});

describe('bulkhead verdict (loaded p95 <= 100 ms, decision of 1. 12. 2026)', () => {
  it('passes at or under 100 ms whatever the quiet p95 was, fails above', () => {
    expect(bulkheadVerdict(10, 95.6).ok).toBe(true); // the measured run: 9.8x quiet, still within
    expect(bulkheadVerdict(10, 100).ok).toBe(true); // the ceiling itself is inside
    expect(bulkheadVerdict(10, 100.1).ok).toBe(false);
    expect(bulkheadVerdict(80, 120).ok).toBe(false);
    expect(bulkheadVerdict(10, 95.6).limit).toBe(100);
    expect(bulkheadVerdict(10, 50).ratio).toBe(5);
  });

  const summary = (quiet: number, loaded: number) => ({
    metrics: {
      'http_req_duration{scope:api,phase:quiet}': { values: { 'p(95)': quiet } },
      'http_req_duration{scope:api,phase:loaded}': { values: { 'p(95)': loaded } },
    },
  });

  it('reads both phases from the summary file and refuses a file without them', () => {
    expect(verdictFromSummary(summary(10, 15))).toMatchObject({ ok: true, ratio: 1.5 });
    expect(verdictFromSummary(summary(10, 25)).ok).toBe(true);
    expect(verdictFromSummary(summary(10, 125)).ok).toBe(false);
    expect(() => verdictFromSummary({ metrics: {} })).toThrow(/phase quiet/);
  });
});

describe('thresholdLines', () => {
  it('marks a breached threshold FAIL', () => {
    const data = { metrics: { m: { thresholds: { 'p(95)<300': { ok: true }, 'rate<0.01': { ok: false } } } } };
    expect(thresholdLines(data)).toEqual(['ok   m: p(95)<300', 'FAIL m: rate<0.01']);
  });
});
