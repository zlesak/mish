import type { ContentCount } from '../../../shared/content-count';
import type { StudentChapterResults } from '../../assessment';
import type { UsedCourse } from '../../courses';
import { pragueOffset } from '../heatmap';

/**
 * The summary of use for the administrator (#1061, AN-071…AN-073): anonymous counts of the last SUMMARY_MONTHS months,
 * from what is already stored. Pure: the service reads, this counts and decides what may be shown.
 */

/** A number about the students of one course, group or quiz is shown only from this many students on (AN-072). */
export const SUMMARY_MIN_STUDENTS = 10;
export const SUMMARY_MONTHS = 12;
export const SUMMARY_TIME_ZONE = 'Europe/Prague';
export const SUMMARY_MAX_COURSES = 200;
export const SUMMARY_MAX_CHAPTERS = 10;

/** `few` = fewer than the minimum of students; `withheld` = showing it would give away such a number by subtraction. */
export type FigureStatus = 'shown' | 'few' | 'withheld';

/** null below the minimum, zero included. */
export const fromMinimum = (students: number): number | null => (students >= SUMMARY_MIN_STUDENTS ? students : null);

export interface CourseFigures {
  readonly courseId: string;
  readonly name: string;
  readonly status: FigureStatus;
  readonly students: number | null;
  readonly attempts: number | null;
  readonly averagePercent: number | null;
}

export interface UseSummary {
  readonly computedAt: string;
  readonly fromMonth: string;
  readonly toMonth: string;
  readonly minStudents: number;
  readonly content: Readonly<Record<'chapters' | 'models' | 'quizzes' | 'courses', ContentCount>>;
  readonly months: readonly { month: string; lastRequestPeople: number; quizStudents: number | null }[];
  readonly attempts: { readonly status: FigureStatus; readonly count: number | null };
  readonly readChapters: {
    readonly recording: boolean;
    readonly chapters: readonly { chapterId: string; name: string; students: number }[];
  };
  readonly courses: { readonly truncated: boolean; readonly rows: readonly CourseFigures[] };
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

/** Students of the given chapters (null = quizzes without a chapter). */
type StudentsOf = ReadonlyMap<string | null, ReadonlySet<string>>;

/** Whether the students with results in `chapters` are nobody or at least the minimum: nothing small to subtract. */
function safeDifference(byChapter: StudentsOf, chapters: Iterable<string | null>): boolean {
  const found = new Set<string>();
  for (const chapterId of chapters) {
    for (const student of byChapter.get(chapterId) ?? []) {
      found.add(student);
      if (found.size >= SUMMARY_MIN_STUDENTS) return true;
    }
  }
  return found.size === 0;
}

/**
 * The figures of the courses and the total of attempts. A course counts every finished attempt at a quiz of its
 * chapters. Courses share chapters and the total covers them all, so a number of a small group could be had by
 * subtraction: a course is shown only if what it has over each shown course (and the other way round) is nobody or at
 * least the minimum of students, and the total only if so is what no shown course covers. The courses with more students
 * are taken first.
 */
export function courseFigures(
  courses: readonly UsedCourse[],
  results: readonly StudentChapterResults[],
): { attempts: UseSummary['attempts']; rows: CourseFigures[] } {
  const byChapter = new Map<string | null, Map<string, { attempts: number; sum: number }>>();
  for (const r of results) {
    let students = byChapter.get(r.chapterId);
    if (!students) byChapter.set(r.chapterId, (students = new Map()));
    students.set(r.userId, { attempts: r.attempts, sum: r.percentageSum });
  }
  const studentsOf: StudentsOf = new Map([...byChapter].map(([id, students]) => [id, new Set(students.keys())]));
  const counted = courses.map((course) => {
    const students = new Map<string, { attempts: number; sum: number }>();
    for (const chapterId of new Set(course.chapterIds)) {
      for (const [student, r] of byChapter.get(chapterId) ?? []) {
        const total = students.get(student) ?? { attempts: 0, sum: 0 };
        students.set(student, { attempts: total.attempts + r.attempts, sum: total.sum + r.sum });
      }
    }
    return { course, chapters: new Set<string | null>(course.chapterIds), students };
  });
  const shown: typeof counted = [];
  const without = (a: ReadonlySet<string | null>, b: ReadonlySet<string | null>) => [...a].filter((x) => !b.has(x));
  // A stable sort: courses with as many students stay in the order of their names.
  for (const c of [...counted].sort((a, b) => b.students.size - a.students.size)) {
    if (c.students.size < SUMMARY_MIN_STUDENTS) continue;
    const safe = shown.every(
      (s) =>
        safeDifference(studentsOf, without(c.chapters, s.chapters)) &&
        safeDifference(studentsOf, without(s.chapters, c.chapters)),
    );
    if (safe) shown.push(c);
  }
  const rows = counted.map((c): CourseFigures => {
    const base = { courseId: c.course.id, name: c.course.name };
    if (!shown.includes(c)) {
      const status = c.students.size < SUMMARY_MIN_STUDENTS ? 'few' : 'withheld';
      return { ...base, status, students: null, attempts: null, averagePercent: null };
    }
    const each = [...c.students.values()];
    return {
      ...base,
      status: 'shown',
      students: each.length,
      attempts: each.reduce((n, s) => n + s.attempts, 0),
      // Every student weighs the same, however many attempts they made.
      averagePercent: Math.round(each.reduce((n, s) => n + s.sum / s.attempts, 0) / each.length),
    };
  });
  const covered = new Set(shown.flatMap((s) => [...s.chapters]));
  const rest = [...byChapter.keys()].filter((chapterId) => !covered.has(chapterId));
  const everybody = new Set(results.map((r) => r.userId));
  const status: FigureStatus =
    everybody.size < SUMMARY_MIN_STUDENTS ? 'few' : safeDifference(studentsOf, rest) ? 'shown' : 'withheld';
  const count = status === 'shown' ? results.reduce((n, r) => n + r.attempts, 0) : null;
  return { attempts: { status, count }, rows };
}
