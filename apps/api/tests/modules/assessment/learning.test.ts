// The learning records of `assessment` as pure functions (ADR 0008 R72, R79; ASM-066, AN-002, AN-012, AN-013): every
// question type in closed tokens, nothing a person wrote, nothing that joins the record to the attempt or the user, and
// each record valid against the kit's closed schema. The transaction and once-per-attempt live in attempts.test.ts.
import { describe, expect, it } from 'vitest';
import { learnerKey, learningStatementSchema, type Principal, type Role } from '@mish/service-kit';
import { createAttemptPlan, seededRng, snapshotForAttempt } from '@mish/quiz-core/attempt';
import { grade, type SubmittedAnswer } from '@mish/quiz-core/grading';
import type { Quiz } from '@mish/quiz-core';
import type { AttemptDocument, ResultDocument, SavedAnswerDoc } from '../../../src/modules/assessment/attempt';
import { AREA_ID, fullQuiz, K, MODEL } from './harness.fixture';
import { attemptedRecord, completionRecord, isLearner } from '../../../src/modules/assessment/learning';

const START = Date.parse('2026-01-15T10:00:00.000Z');
const at = (ms: number) => new Date(START + ms);

function attemptOf(quiz: Quiz, over: Partial<AttemptDocument> = {}): AttemptDocument {
  const snap = snapshotForAttempt(quiz, new Map([['m1', MODEL]]));
  if (!snap.ok) throw new Error('snapshot');
  return {
    _id: 'ATTEMPT-ID-KANAREK',
    userId: 'USER-SUB-KANAREK',
    quizId: 'quiz-1',
    number: 2,
    state: 'in-progress',
    startedAt: at(0),
    deadline: at(15 * 60_000),
    timeLimit: 15,
    maxAttempts: null,
    showCorrectAnswers: false,
    quizName: 'Kvíz o mozku',
    chapterId: 'ch-1',
    chapterName: 'Mozek',
    snapshot: snap.snapshot,
    plan: createAttemptPlan(snap.snapshot, seededRng('learning-test')),
    answers: {},
    writeCount: 0,
    resultId: null,
    endedAt: null,
    ...over,
  };
}

/** The letter of `color` in q6 of this attempt. */
const letter = (a: AttemptDocument, color: string) =>
  a.plan.questions.find((p) => p.questionId === 'q6')!.letters!.find((l) => l.color === color)!.letter;

function close(a: AttemptDocument, answers: Record<string, SavedAnswerDoc>, endedAt: Date): ResultDocument {
  const given: SubmittedAnswer[] = Object.entries(answers).map(([questionId, s]) => ({ questionId, answer: s.answer }));
  const g = grade(a.snapshot, a.plan, given);
  return {
    _id: 'RESULT-ID-KANAREK',
    quizId: a.quizId,
    attemptId: a._id,
    attemptNumber: a.number,
    userId: a.userId,
    userName: 'Bart Student',
    userNameKey: 'bart student',
    name: a.quizName,
    nameKey: a.quizName,
    chapterId: a.chapterId,
    chapterName: a.chapterName,
    completion: 'submitted',
    maxScore: g.maxScore,
    totalScore: g.totalScore,
    percentage: g.percentage,
    showCorrectAnswers: false,
    items: [...g.items],
    created: endedAt,
    learner: true,
  };
}

const saved = (answer: SavedAnswerDoc['answer'], ms: number): SavedAnswerDoc => ({ seq: 1, answer, savedAt: at(ms) });

/** Validates what the publisher would write: the record plus the fields it adds itself. */
function asStatement(input: ReturnType<typeof completionRecord>) {
  return learningStatementSchema.parse({
    k: learnerKey('bart', 'mish-test-learner-key-0000000000000000'),
    v: input.v,
    o: input.o,
    ...(input.r === undefined ? {} : { r: input.r }),
    c: { ...input.c, src: 'server', rel: 'test' },
    ts: input.ts,
  });
}

describe('learning records of attempts (ASM-066, AN-013)', () => {
  it('AN-012: a learner is a student without teacher and admin', () => {
    const p = (...roles: Role[]): Principal => ({ sub: 's', roles: new Set(roles) });
    expect(isLearner(p('student'))).toBe(true);
    expect(isLearner(p('student', 'teacher'))).toBe(false);
    expect(isLearner(p('student', 'admin'))).toBe(false);
    expect(isLearner(p('teacher'))).toBe(false);
    expect(isLearner(p('admin'))).toBe(false);
    expect(isLearner(p())).toBe(false);
  });

  it('ASM-066: attempted = quiz with the attempt number and chapter, at the start; no attemptId', () => {
    const a = attemptOf(fullQuiz());
    const rec = attemptedRecord(a);
    expect(rec).toEqual({
      v: 'attempted',
      o: { t: 'quiz', id: 'quiz-1' },
      c: { quizId: 'quiz-1', chapterId: 'ch-1', attempt: 2 },
      ts: at(0),
    });
    expect(asStatement(rec)).toBeTruthy();
    expect(attemptedRecord(attemptOf(fullQuiz(), { chapterId: null })).c).toEqual({ quizId: 'quiz-1', attempt: 2 });
  });

  it('AN-013: every question type in closed tokens – ids, pairs, area colour; open answer and its key never', () => {
    const a = attemptOf(fullQuiz());
    const answers = {
      q1: saved({ type: 'SINGLE_CHOICE', itemId: 'o1-1' }, 10_000),
      q2: saved({ type: 'MULTIPLE_CHOICE', itemIds: ['o2-3', 'o2-1'] }, 20_000),
      q3: saved({ type: 'OPEN_TEXT', text: `${K} odpověď studenta` }, 30_000),
      q4: saved({ type: 'MATCHING', matches: { l1: 'r2', l2: 'r1', l3: 'r3' } }, 40_000),
      q5: saved({ type: 'ORDERING', order: ['i3', 'i1', 'i5', 'i2', 'i4'] }, 50_000),
      q6: saved({ type: 'TEXTURE_CLICK', letter: letter(a, '#00ff00') }, 60_000),
    };
    const result = close(a, answers, at(120_000));
    const rec = completionRecord(a, result, answers, new Set());
    expect(rec.v).toBe('completed');
    expect(rec.o).toEqual({ t: 'quiz', id: 'quiz-1' });
    expect(rec.c).toEqual({ quizId: 'quiz-1', chapterId: 'ch-1', attempt: 2 });
    expect(rec.ts).toEqual(at(120_000));
    expect(rec.r).toMatchObject({ completion: 'submitted', durationMs: 120_000 });
    expect(rec.r!.score).toBeCloseTo(result.percentage / 100, 10);
    expect(rec.r!.q).toEqual([
      { id: 'q1', o: 'incorrect', resp: ['o1-1'], key: ['o1-2'], lastMs: 10_000 },
      { id: 'q2', o: 'correct', resp: ['o2-3', 'o2-1'], key: ['o2-1', 'o2-3'], lastMs: 20_000 },
      { id: 'q3', o: expect.any(String), lastMs: 30_000 },
      { id: 'q4', o: 'incorrect', resp: ['l1=r2', 'l2=r1', 'l3=r3'], key: ['l1=r2', 'l2=r3', 'l3=r1'], lastMs: 40_000 },
      {
        id: 'q5',
        o: 'correct',
        resp: ['i3', 'i1', 'i5', 'i2', 'i4'],
        key: ['i3', 'i1', 'i5', 'i2', 'i4'],
        lastMs: 50_000,
      },
      { id: 'q6', o: 'incorrect', resp: ['area-krk'], key: [AREA_ID], lastMs: 60_000 },
    ]);
    expect(Object.keys(rec.r!.q![2]!).sort()).toEqual(['id', 'lastMs', 'o']);
    // AN-002: nothing a person wrote, nothing that joins the record to the attempt, the result or the user
    const json = JSON.stringify(rec);
    for (const banned of [
      K,
      'odpověď',
      'ATTEMPT-ID-KANAREK',
      'RESULT-ID-KANAREK',
      'USER-SUB-KANAREK',
      'Bart',
      'Mozek',
      'Jedna',
    ]) {
      expect(json).not.toContain(banned);
    }
    expect(asStatement(rec).r!.q).toHaveLength(6);
  });

  it('AN-013: unanswered questions carry the key but no response; an explicitly cleared answer keeps its time', () => {
    const a = attemptOf(fullQuiz());
    const answers = { q2: saved({ type: 'MULTIPLE_CHOICE', itemIds: [] }, 5_000) };
    const rec = completionRecord(a, close(a, answers, at(60_000)), answers, new Set());
    expect(rec.r!.q![0]).toEqual({ id: 'q1', o: 'unanswered', key: ['o1-2'] });
    expect(rec.r!.q![1]).toEqual({ id: 'q2', o: 'unanswered', key: ['o2-1', 'o2-3'], lastMs: 5_000 });
    expect(rec.r!.q![2]).toEqual({ id: 'q3', o: 'unanswered' });
    expect(asStatement(rec)).toBeTruthy();
  });

  it('R79: off = the answer came with the submission or after the deadline; in-time saves are not off', () => {
    const a = attemptOf(fullQuiz());
    const deadline = 15 * 60_000;
    const answers = {
      q1: saved({ type: 'SINGLE_CHOICE', itemId: 'o1-2' }, 60_000), // its own save, in time
      q2: saved({ type: 'MULTIPLE_CHOICE', itemIds: ['o2-1'] }, deadline), // at the deadline exactly: in time
      q4: saved({ type: 'MATCHING', matches: { l1: 'r2' } }, deadline + 1), // saved in the tolerance: queue flushed late
      q5: saved({ type: 'ORDERING', order: ['i1', 'i2', 'i3', 'i4', 'i5'] }, 600_000), // in the submission body
    };
    const rec = completionRecord(a, close(a, answers, at(600_000)), answers, new Set(['q5']));
    const off = Object.fromEntries(rec.r!.q!.map((q) => [q.id, q.off === true]));
    expect(off).toEqual({ q1: false, q2: false, q3: false, q4: true, q5: true, q6: false });
    // an attempt without a deadline: only the submission body counts
    const free = attemptOf(fullQuiz({ timeLimit: 0 }), { deadline: null });
    const r2 = completionRecord(free, close(free, answers, at(600_000)), answers, new Set());
    expect(r2.r!.q!.some((q) => q.off === true)).toBe(false);
  });

  it('an attempt without a limit that ran longer than the schema allows drops the durations, never fails the close', () => {
    const free = attemptOf(fullQuiz({ timeLimit: 0 }), { deadline: null });
    const eightDays = 8 * 24 * 3600 * 1000;
    const answers = { q1: saved({ type: 'SINGLE_CHOICE', itemId: 'o1-2' }, eightDays - 1000) };
    const rec = completionRecord(free, close(free, answers, at(eightDays)), answers, new Set());
    expect(rec.r!.durationMs).toBeUndefined();
    expect(rec.r!.q![0]).toEqual({ id: 'q1', o: 'correct', resp: ['o1-2'], key: ['o1-2'] });
    expect(asStatement(rec)).toBeTruthy();
  });

  it('AN-013: 100 questions with UUID items stay one valid record (size measured for the report)', () => {
    const uuid = (i: number, j: number) =>
      `${String(i).padStart(8, '0')}-0000-4000-8000-${String(j).padStart(12, '0')}`;
    const quiz = fullQuiz({
      questions: Array.from({ length: 100 }, (_, i) => ({
        questionId: uuid(i, 999),
        type: 'MULTIPLE_CHOICE' as const,
        questionText: 'Otázka',
        points: 1,
        options: Array.from({ length: 6 }, (_, j) => ({ itemId: uuid(i, j), text: `Možnost ${j}` })),
        key: { correctItemIds: [uuid(i, 0), uuid(i, 1)] },
      })),
    });
    const a = attemptOf(quiz);
    const answers = Object.fromEntries(
      quiz.questions.map((q, i) => [
        q.questionId,
        saved({ type: 'MULTIPLE_CHOICE', itemIds: [uuid(i, 0), uuid(i, 2)] }, 1000 + i),
      ]),
    );
    const rec = completionRecord(a, close(a, answers, at(900_000)), answers, new Set());
    const bytes = Buffer.byteLength(JSON.stringify(asStatement(rec)));
    expect(rec.r!.q).toHaveLength(100);
    // 100 questions × (question id + 2 answer + 2 key UUIDs): 25 159 B measured; the DETAIL's ~10 kB assumed short ids.
    expect(bytes).toBeLessThan(32 * 1024);
  });
});
