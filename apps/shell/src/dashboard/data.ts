import { useAuth } from '@mish/auth';
import { useListChapterReadingProgress, useListChapters } from '@mish/api-client/chapters';
import { useGetQuizResultsOverview, useListMyAttempts, useListQuizResults } from '@mish/api-client/assessment';
import { useListQuizzes } from '@mish/api-client/quizzes';
import { useListCourses } from '@mish/api-client/courses';

/**
 * What the overview asks the API (R55): existing listings only, each block its own query, a fixed number of calls –
 * student 5 + "Moje studium" + "Moje kurzy" = 7 (an admin who does not teach 6: reading, attempts,
 * the two of the news and the two of "Vyžaduje pozornost"), teacher 2 drafts + 1 results + at most 2 overviews + 2
 * "Vyžaduje pozornost" (quizzes and chapters, PV-8) + "Moje kurzy" = 8, never above 8 (the limit that keeps
 * LCP < 2.5 s). The access rules are the listings' own (NAV-005): a student gets
 * published content of chapters they may read, the teacher's drafts are asked with an explicit `ownerId` because a
 * teacher sees every quiz (Q10 A).
 *
 * A failed request is shown as that block's error with a retry, so a query does not retry on its own (`retry: false`).
 */
const query = { retry: false } as const;
const newest = { sortBy: 'updated', sortDir: 'desc' } as const;

/** Rows a list shows, and how much the page reads to fill them. */
export const limits = {
  reading: 3,
  /** Reading-progress rows read to find three chapters still in progress (the fully read ones are dropped, #252). */
  readingScan: 20,
  attempts: 5,
  /** Published quizzes read to find five the student has not taken (the done ones are subtracted). */
  quizzesScan: 20,
  /** `latestPerQuiz` results: the newest five are shown, all of them tell which quizzes are done. */
  resultsScan: 100,
  shown: 5,
  /**
   * Quizzes of the teacher that get an overview (average, worst question) – one request each. 3 → 2 in PV-8: the
   * chapters of "Vyžaduje pozornost" took the eighth call (R55).
   */
  overviews: 2,
  /** Students' results read to find five distinct quizzes. */
  submittedScan: 30,
} as const;

/**
 * "Moje kurzy" (PV-4, CRS-030): a student's are the published courses with a chapter they may read (`visible`), a
 * teacher's the courses they own (`mine` – never someone else's, Q10 A lets a teacher see every course). The first
 * five by name; `total` says how many there are.
 */
const courseList = { sortBy: 'name', sortDir: 'asc', size: limits.shown } as const;

/**
 * `learner`: a student. An admin reads everything, so has no "Moje kurzy", learning records (AN-012) or quizzes to
 * take and results (NAV-033), and is asked what needs repair instead.
 */
export function useStudentData(learner = true) {
  return {
    courses: useListCourses({ visible: true, ...courseList }, { query: { ...query, enabled: learner } }),
    reading: useListChapterReadingProgress({ size: limits.readingScan }, { query }),
    attempts: useListMyAttempts({ state: 'in-progress', size: limits.attempts }, { query }),
    quizzes: useListQuizzes({ state: 'published', ...newest, size: limits.quizzesScan }, { query }),
    results: useListQuizResults(
      { latestPerQuiz: true, sortBy: 'created', sortDir: 'desc', size: limits.resultsScan },
      { query: { ...query, enabled: learner } },
    ),
    chapters: useListChapters({ state: 'published', ...newest, size: limits.shown }, { query }),
    issues: useListQuizzes(
      { hasIssues: true, ...newest, size: limits.shown },
      { query: { ...query, enabled: !learner } },
    ),
    chapterIssues: useListChapters(
      { hasIssues: true, ...newest, size: limits.shown },
      { query: { ...query, enabled: !learner } },
    ),
  };
}

export function useTeacherData() {
  const { user } = useAuth();
  const ownerId = user?.id ?? '';
  return {
    userId: ownerId,
    draftChapters: useListChapters(
      { state: 'draft', ownerId, ...newest, size: limits.shown },
      { query: { ...query, enabled: ownerId !== '' } },
    ),
    draftQuizzes: useListQuizzes(
      { state: 'draft', ownerId, ...newest, size: limits.shown },
      { query: { ...query, enabled: ownerId !== '' } },
    ),
    // "Nově odevzdané kvízy": students' results only (#395, ASM-060), the overview's own rule decided by the server – a
    // quiz only staff tried would show "0 odevzdání". The listing's access still applies (own quizzes, R49).
    results: useListQuizResults(
      { learnersOnly: true, sortBy: 'created', sortDir: 'desc', size: limits.submittedScan },
      { query },
    ),
    // "Vyžaduje pozornost" (QZ-047, CH-039, NAV-010): the server's own filter (owner, *.list-issues), with a real total.
    issues: useListQuizzes({ hasIssues: true, ...newest, size: limits.shown }, { query }),
    chapterIssues: useListChapters({ hasIssues: true, ...newest, size: limits.shown }, { query }),
    courses: useListCourses({ mine: true, ...courseList }, { query: { ...query, enabled: ownerId !== '' } }),
  };
}

/** One quiz's overview (average, worst question): a row of "Nově odevzdané kvízy" asks for its own. */
export const useQuizOverview = (quizId: string, enabled: boolean) =>
  useGetQuizResultsOverview({ quizId }, { query: { ...query, enabled } });
