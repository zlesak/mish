import { describe, expect, it } from 'vitest';
import {
  acceptsWrites,
  closesAt,
  deadlineOf,
  remainingSeconds,
  TOLERANCE_MS,
} from '../../../src/modules/assessment/time';
import { bandOf, OverviewAccumulator } from '../../../src/modules/assessment/overview';

const at = (iso: string) => new Date(iso);

describe('time of an attempt (R44, pure)', () => {
  it('ASM-002: deadline = start by the server clock + limit in minutes', () => {
    expect(deadlineOf(at('2026-03-01T10:00:00.000Z'), 15)).toEqual(at('2026-03-01T10:15:00.000Z'));
  });

  it('ASM-003: limit 0 = no deadline, no close time, writes always accepted', () => {
    expect(deadlineOf(at('2026-03-01T10:00:00.000Z'), 0)).toBeNull();
    expect(closesAt(null)).toBeNull();
    expect(acceptsWrites(null, at('2030-01-01T00:00:00.000Z'))).toBe(true);
    expect(remainingSeconds(null, at('2026-03-01T10:00:00.000Z'))).toBeNull();
  });

  it('ASM-047: accepted up to deadline + 15 s inclusive, refused 1 ms later', () => {
    const deadline = at('2026-03-01T10:15:00.000Z');
    expect(TOLERANCE_MS).toBe(15_000);
    expect(acceptsWrites(deadline, at('2026-03-01T10:15:15.000Z'))).toBe(true);
    expect(acceptsWrites(deadline, at('2026-03-01T10:15:15.001Z'))).toBe(false);
    expect(closesAt(deadline)).toEqual(at('2026-03-01T10:15:15.000Z'));
  });

  it('ASM-006: whole seconds to the deadline, never negative, tolerance not added', () => {
    const deadline = at('2026-03-01T10:15:00.000Z');
    expect(remainingSeconds(deadline, at('2026-03-01T10:10:00.000Z'))).toBe(300);
    expect(remainingSeconds(deadline, at('2026-03-01T10:10:00.400Z'))).toBe(299);
    expect(remainingSeconds(deadline, at('2026-03-01T10:18:00.000Z'))).toBe(0);
    expect(remainingSeconds(deadline, at('2026-03-01T10:15:10.000Z'))).toBe(0);
  });
});

describe('overview (ASM-060, pure)', () => {
  const r = (
    userId: string,
    percentage: number,
    created: string,
    outcomes: ('correct' | 'incorrect' | 'unanswered')[],
  ) => ({
    userId,
    name: `Kvíz ${created}`,
    percentage,
    created: at(created),
    items: outcomes.map((outcome, i) => ({
      questionId: `q${i + 1}`,
      outcome,
      question: { questionText: `Otázka ${i + 1} (${created})`, type: 'OPEN_TEXT' },
    })),
  });

  it('ASM-060: 40, 80, 100 % → average 73.3, bands 40–50, 80–90 and 90–100 once each; per question shares', () => {
    const acc = new OverviewAccumulator('quiz-1');
    acc.add(r('bart', 40, '2026-03-01T10:00:00Z', ['correct', 'unanswered']));
    acc.add(r('bart', 80, '2026-03-02T10:00:00Z', ['correct', 'incorrect']));
    acc.add(r('bert', 100, '2026-03-03T10:00:00Z', ['correct', 'correct', 'unanswered']));
    const o = acc.result();
    expect(o.attemptCount).toBe(3);
    expect(o.studentCount).toBe(2);
    expect(o.averagePercentage).toBeCloseTo(73.333, 3);
    expect(o.distribution.filter((b) => b.count > 0)).toEqual([
      { fromPercent: 40, toPercent: 50, count: 1 },
      { fromPercent: 80, toPercent: 90, count: 1 },
      { fromPercent: 90, toPercent: 100, count: 1 },
    ]);
    expect(o.distribution).toHaveLength(10);
    expect(o.quizName).toBe('Kvíz 2026-03-03T10:00:00Z');
    expect(o.questions.map((q) => [q.questionId, q.resultCount, q.correctShare, q.unansweredShare])).toEqual([
      ['q1', 3, 1, 0],
      ['q2', 3, 1 / 3, 1 / 3],
      ['q3', 1, 0, 1],
    ]);
    // the text of the newest result that has the question
    expect(o.questions[1]!.questionText).toBe('Otázka 2 (2026-03-03T10:00:00Z)');
  });

  it('ASM-060: a question only older results had keeps its own text; no results = null average', () => {
    const acc = new OverviewAccumulator('quiz-1');
    acc.add(r('bart', 50, '2026-03-01T10:00:00Z', ['correct', 'correct', 'incorrect']));
    acc.add(r('bert', 50, '2026-03-02T10:00:00Z', ['correct']));
    expect(acc.result().questions.map((q) => q.questionText)).toEqual([
      'Otázka 1 (2026-03-02T10:00:00Z)',
      'Otázka 2 (2026-03-01T10:00:00Z)',
      'Otázka 3 (2026-03-01T10:00:00Z)',
    ]);
    const none = new OverviewAccumulator('quiz-2').result();
    expect(none).toMatchObject({ attemptCount: 0, studentCount: 0, averagePercentage: null, questions: [] });
  });

  it('ASM-060: a result counts in the band of the number it shows: 59.6 % with the limit 50 reads 60 %', () => {
    const acc = new OverviewAccumulator('quiz-1');
    acc.add({ ...r('bart', 59.6, '2026-03-01T10:00:00Z', ['correct']), passPercent: 50 }); // shown 60 %
    acc.add(r('bert', 59.6, '2026-03-01T10:00:00Z', ['correct'])); // failed of 60: shown 59 %
    expect(acc.result().distribution.filter((b) => b.count > 0)).toEqual([
      { fromPercent: 50, toPercent: 60, count: 1 },
      { fromPercent: 60, toPercent: 70, count: 1 },
    ]);
  });

  it('ASM-060: bands – the upper bound belongs to the next band, 100 stays in the last', () => {
    expect([0, 9.99, 10, 39.9, 40, 89.99, 90, 99.9, 100].map(bandOf)).toEqual([0, 0, 1, 3, 4, 8, 9, 9, 9]);
  });
});
