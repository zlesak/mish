import { describe, expect, it } from 'vitest';
import {
  buildSummary,
  roundedCount,
  summaryRange,
  type SummaryInput,
  type UseSummary,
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
const count = { published: 0, drafts: 0 };
const summary = (input: Partial<SummaryInput>): UseSummary =>
  buildSummary({
    computedAt: new Date('2027-01-02T09:00:00Z'),
    months: ['2026-12', '2027-01'],
    content: { chapters: count, models: count, quizzes: count, courses: count },
    lastRequests: new Map(),
    quizStudents: new Map(),
    results: [],
    courses: [],
    readers: [],
    recording: true,
    ...input,
  });

describe('rounding of numbers about people (AN-072)', () => {
  it('goes to tens and gives nothing below 10', () => {
    expect([0, 9, 10, 14, 15, 24, 25].map(roundedCount)).toEqual([null, null, 10, 10, 20, 20, 30]);
  });

  it('applies to every month: one of 9 has no number, one of 10 has it', () => {
    const { months } = summary({
      lastRequests: new Map([
        ['2026-12', 9],
        ['2027-01', 16],
      ]),
      quizStudents: new Map([
        ['2026-12', 9],
        ['2027-01', 10],
      ]),
    });
    expect(months).toEqual([
      { month: '2026-12', lastRequestPeople: null, quizStudents: null },
      { month: '2027-01', lastRequestPeople: 20, quizStudents: 10 },
    ]);
  });

  it('gives attempts and success only from 10 students, success to 5 %', () => {
    const few = summary({ courses: [course('A', 'c1')], results: results('c1', 9, 1, 30) });
    expect(few.attempts).toBeNull();
    expect(few.courses.rows[0]).toMatchObject({ students: null, attempts: null, averagePercent: null });
    // s1: 9 attempts of 100 % and 1 of 40 % = 94; every student weighs the same: (94 + 9 × 40) / 10 = 45.4.
    const enough = summary({
      courses: [course('A', 'c1', 'c2')],
      results: [...results('c1', 10, 1, 1, 40), ...results('c2', 1, 1, 9, 100)],
    });
    expect(enough.attempts).toBe(20);
    expect(enough.courses.rows).toEqual([{ courseId: 'A', name: 'A', students: 10, attempts: 20, averagePercent: 45 }]);
  });

  it.each([
    [47, 45],
    [48, 50],
  ])('rounds an average success of %s per cent to %s', (percent, shown) => {
    const { courses } = summary({ courses: [course('A', 'c1')], results: results('c1', 10, 1, 1, percent) });
    expect(courses.rows[0]!.averagePercent).toBe(shown);
  });

  it('orders and cuts the read chapters by the rounded number and the name', () => {
    const readers = [
      { chapterId: 'z', name: 'Z', students: 14 },
      { chapterId: 'a', name: 'A', students: 11 },
      { chapterId: 'b', name: 'B', students: 15 },
      { chapterId: 'x', name: 'X', students: 9 },
    ];
    expect(summary({ readers }).readChapters.chapters.map((c) => [c.name, c.students])).toEqual([
      ['B', 20],
      ['A', 10],
      ['Z', 10],
    ]);
  });
});

/** The values a published number can stand for; one that is no ten was not rounded and stands for itself. */
function band(n: number | null): [number, number] {
  if (n === null) return [0, 9];
  if (n % 10 !== 0) return [n, n];
  return n === 10 ? [10, 14] : [n - 5, n + 4];
}

/** The most a small group can be, as far as it can be told by subtracting published numbers. */
const highest = (plus: (number | null)[], minus: (number | null)[]): number =>
  plus.reduce<number>((n, v) => n + band(v)[1], 0) - minus.reduce<number>((n, v) => n + band(v)[0], 0);

describe('a small group cannot be computed by subtraction (AN-072)', () => {
  /** Either the answers do not differ with the small group at all, or what can be computed reaches 10 and more. */
  function hidden(small: Partial<SummaryInput>, without: Partial<SummaryInput>, most: (s: UseSummary) => number) {
    const answer = summary(small);
    if (JSON.stringify(answer) !== JSON.stringify(summary(without))) expect(most(answer)).toBeGreaterThanOrEqual(10);
  }
  const row = (s: UseSummary, i: number) => s.courses.rows[i]!;

  it('two overlapping courses and the total', () => {
    const courses = [course('A', 'c1', 'c2'), course('B', 'c2', 'c3')];
    const apart = [...results('c1', 10), ...results('c3', 10, 100)];
    hidden({ courses, results: [...apart, ...results('c2', 1, 200, 7)] }, { courses, results: apart }, (s) =>
      highest([row(s, 0).attempts, row(s, 1).attempts], [s.attempts]),
    );
  });

  it('the students of a month less a shown course', () => {
    const of = (other: number) => ({
      courses: [course('A', 'c1')],
      results: [...results('c1', 13), ...results('c2', other, 100)],
      quizStudents: new Map([['2027-01', 13 + other]]),
    });
    hidden(of(3), of(0), (s) => highest([s.months[1]!.quizStudents], [row(s, 0).students]));
  });

  it.each([
    ['two courses a few students apart', [course('A', 'c1'), course('B', 'c3', 'c2')]],
    ['a course that holds all of another', [course('A', 'c1'), course('B', 'c1', 'c2')]],
  ])('%s', (_, courses) => {
    const of = (small: number) => ({
      courses,
      results: [...results('c1', 10), ...results('c3', 10), ...results('c2', small, 100)],
    });
    hidden(of(7), of(0), (s) => highest([row(s, 1).students], [row(s, 0).students]));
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
