import type { ContentCount } from '../../../shared/content-count';
import type { StudentChapterResults } from '../../assessment';
import type { UsedCourse } from '../../courses';
import { pragueOffset } from '../heatmap';

/**
 * The summary of use for the administrator (#1061, AN-071…AN-073): anonymous counts of the last SUMMARY_MONTHS months,
 * from what is already stored. Pure: the service reads, this counts. No exact number about people leaves it: the answer,
 * the cache and the file hold only the rounded ones (AN-072).
 */

/** A number about people is given only from this many on (AN-072); of students behind a figure as well. */
export const SUMMARY_MIN_STUDENTS = 10;
export const SUMMARY_MONTHS = 12;
export const SUMMARY_TIME_ZONE = 'Europe/Prague';
export const SUMMARY_MAX_COURSES = 200;
export const SUMMARY_MAX_CHAPTERS = 10;

/** A count of people or attempts to tens (15 → 20); null = fewer than the minimum, zero included. */
export const roundedCount = (n: number): number | null => (n < SUMMARY_MIN_STUDENTS ? null : Math.round(n / 10) * 10);

export interface CourseFigures {
  readonly courseId: string;
  readonly name: string;
  readonly students: number | null;
  readonly attempts: number | null;
  readonly averagePercent: number | null;
}

export interface ReadChapter {
  readonly chapterId: string;
  readonly name: string;
  readonly students: number;
}

export interface UseSummary {
  readonly computedAt: string;
  readonly fromMonth: string;
  readonly toMonth: string;
  readonly minStudents: number;
  readonly content: Readonly<Record<'chapters' | 'models' | 'quizzes' | 'courses', ContentCount>>;
  readonly months: readonly { month: string; lastRequestPeople: number | null; quizStudents: number | null }[];
  readonly attempts: number | null;
  readonly readChapters: { readonly recording: boolean; readonly chapters: readonly ReadChapter[] };
  readonly courses: { readonly truncated: boolean; readonly rows: readonly CourseFigures[] };
}

/** The exact counts as the service reads them. */
export interface SummaryInput {
  readonly computedAt: Date;
  readonly months: readonly string[];
  readonly content: UseSummary['content'];
  readonly lastRequests: ReadonlyMap<string, number>;
  readonly quizStudents: ReadonlyMap<string, number>;
  readonly results: readonly StudentChapterResults[];
  /** Published courses, one more than SUMMARY_MAX_COURSES when there are more. */
  readonly courses: readonly UsedCourse[];
  /** Existing chapters with their readers, all of them from the minimum on. */
  readonly readers: readonly ReadChapter[];
  readonly recording: boolean;
}

/** The last SUMMARY_MONTHS calendar months in Prague, the running one last, and the instant the first one began. */
export function summaryRange(now: Date): { months: string[]; from: Date } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SUMMARY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const of = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const [year, month] = [of('year'), of('month')];
  const starts = Array.from({ length: SUMMARY_MONTHS }, (_, i) => Date.UTC(year, month - SUMMARY_MONTHS + i, 1));
  // Prague changes time on the last Sunday of a month at 01:00 UTC: never between the two midnights of a 1st.
  return {
    months: starts.map((t) => new Date(t).toISOString().slice(0, 7)),
    from: new Date(starts[0]! - pragueOffset(starts[0]!)),
  };
}

/** A course counts every finished attempt at a quiz of its chapters; every student weighs the same in its success. */
function courseFigures(course: UsedCourse, results: readonly StudentChapterResults[]): CourseFigures {
  const chapters = new Set<string | null>(course.chapterIds);
  const students = new Map<string, { attempts: number; sum: number }>();
  for (const r of results) {
    if (!chapters.has(r.chapterId)) continue;
    const total = students.get(r.userId) ?? { attempts: 0, sum: 0 };
    students.set(r.userId, { attempts: total.attempts + r.attempts, sum: total.sum + r.percentageSum });
  }
  const base = { courseId: course.id, name: course.name };
  const count = roundedCount(students.size);
  if (count === null) return { ...base, students: null, attempts: null, averagePercent: null };
  const each = [...students.values()];
  const average = each.reduce((n, s) => n + s.sum / s.attempts, 0) / each.length;
  return {
    ...base,
    students: count,
    attempts: roundedCount(each.reduce((n, s) => n + s.attempts, 0)),
    averagePercent: Math.round(average / 5) * 5,
  };
}

export function buildSummary(input: SummaryInput): UseSummary {
  const { months, results } = input;
  const everybody = new Set(results.map((r) => r.userId)).size;
  return {
    computedAt: input.computedAt.toISOString(),
    fromMonth: months[0]!,
    toMonth: months.at(-1)!,
    minStudents: SUMMARY_MIN_STUDENTS,
    content: input.content,
    months: months.map((month) => ({
      month,
      lastRequestPeople: roundedCount(input.lastRequests.get(month) ?? 0),
      quizStudents: roundedCount(input.quizStudents.get(month) ?? 0),
    })),
    attempts: everybody < SUMMARY_MIN_STUDENTS ? null : roundedCount(results.reduce((n, r) => n + r.attempts, 0)),
    readChapters: {
      recording: input.recording,
      // Ordered and cut by the rounded number and the name: the order tells nothing finer.
      chapters: input.readers
        .flatMap((c) => {
          const students = roundedCount(c.students);
          return students === null ? [] : [{ chapterId: c.chapterId, name: c.name, students }];
        })
        .sort((a, b) => b.students - a.students || a.name.localeCompare(b.name, 'cs'))
        .slice(0, SUMMARY_MAX_CHAPTERS),
    },
    courses: {
      truncated: input.courses.length > SUMMARY_MAX_COURSES,
      rows: input.courses.slice(0, SUMMARY_MAX_COURSES).map((course) => courseFigures(course, results)),
    },
  };
}
