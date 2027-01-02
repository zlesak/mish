import { describe, expect, it } from 'vitest';
import {
  courseFigures,
  fromMinimum,
  SUMMARY_MIN_STUDENTS,
  summaryRange,
} from '../../../../src/modules/analytics/summary/use-summary';

/** `n` students from `from`, each with `attempts` attempts of `percent` at a quiz of `chapterId`. */
const results = (chapterId: string | null, n: number, from = 1, attempts = 1, percent = 50) =>
  Array.from({ length: n }, (_, i) => ({
    userId: `s${from + i}`,
    chapterId,
    attempts,
    percentageSum: attempts * percent,
  }));
const course = (id: string, ...chapterIds: string[]) => ({ id, name: id, chapterIds });
const hidden = (status: 'few' | 'withheld') => ({ status, students: null, attempts: null, averagePercent: null });

describe('the minimum size of a group (AN-072)', () => {
  it('is 10 students: 9 and 0 give no number, 10 does', () => {
    expect(SUMMARY_MIN_STUDENTS).toBe(10);
    expect([0, 9, 10].map(fromMinimum)).toEqual([null, null, 10]);
  });
});

describe('the range of the summary', () => {
  it('is the last 12 months in Europe/Prague, from the midnight that began the first', () => {
    // 31 December 23:30 UTC is already January in Prague.
    const { months, from } = summaryRange(new Date('2026-12-31T23:30:00Z'));
    expect(months).toHaveLength(12);
    expect([months[0], months.at(-1)]).toEqual(['2026-02', '2027-01']);
    expect(from.toISOString()).toBe('2026-01-31T23:00:00.000Z');
    // Summer time: Prague is two hours ahead.
    expect(summaryRange(new Date('2027-03-15T12:00:00Z')).from.toISOString()).toBe('2026-03-31T22:00:00.000Z');
  });
});

describe('figures of the courses (AN-073)', () => {
  it('counts students once, all their attempts, and weighs every student the same', () => {
    const { rows, attempts } = courseFigures(
      [course('A', 'c1', 'c2')],
      [...results('c1', 10, 1, 1, 40), ...results('c2', 1, 1, 9, 100)],
    );
    // s1: 1 × 40 and 9 × 100 = 94; the other nine 40 each: (94 + 9 × 40) / 10.
    expect(rows).toEqual([
      { courseId: 'A', name: 'A', status: 'shown', students: 10, attempts: 19, averagePercent: 45 },
    ]);
    expect(attempts).toEqual({ status: 'shown', count: 19 });
  });

  it('gives no number of a course under 10 students, and no total that would give it by subtraction', () => {
    const { rows, attempts } = courseFigures(
      [course('A', 'c1'), course('B', 'c2')],
      [...results('c1', 12), ...results('c2', 9, 100, 3)],
    );
    expect(rows[1]).toEqual({ courseId: 'B', name: 'B', ...hidden('few') });
    // The total minus A would be B's 27 attempts.
    expect(attempts).toEqual({ status: 'withheld', count: null });
  });

  it('shows the total again when what no shown course covers has 10 students', () => {
    const { attempts } = courseFigures(
      [course('A', 'c1'), course('B', 'c2')],
      [...results('c1', 12), ...results('c2', 9, 100), ...results(null, 1, 200)],
    );
    expect(attempts).toEqual({ status: 'shown', count: 22 });
  });

  it('gives no total at all under 10 students', () => {
    expect(courseFigures([], results('c1', 9)).attempts).toEqual({ status: 'few', count: null });
  });

  it('withholds a course that differs from a shown one by a small group', () => {
    // B − A would be the attempts of one student at the quiz of c2.
    const { rows } = courseFigures(
      [course('A', 'c1'), course('B', 'c1', 'c2')],
      [...results('c1', 10), ...results('c2', 1, 100, 4)],
    );
    expect(rows.map((r) => r.status)).toEqual(['withheld', 'shown']);
    expect(rows[0]).toEqual({ courseId: 'A', name: 'A', ...hidden('withheld') });
  });

  it('shows both when the difference is nobody or 10 students and more', () => {
    const same = courseFigures([course('A', 'c1'), course('B', 'c1')], results('c1', 10));
    expect(same.rows.map((r) => r.status)).toEqual(['shown', 'shown']);
    const apart = courseFigures(
      [course('A', 'c1'), course('B', 'c1', 'c2')],
      [...results('c1', 10), ...results('c2', 10, 100)],
    );
    expect(apart.rows.map((r) => r.status)).toEqual(['shown', 'shown']);
  });
});
