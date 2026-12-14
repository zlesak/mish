import { remotes } from '../remotes';

/**
 * Links of the overview into the remotes. The shell does not import a remote's `routes.ts` (MF-02/MF-03), so the
 * templates are repeated here and `links.test.ts` pins every one of them against the remote's route list.
 */
const chapters = remotes.chapters.basePath;
const quizzes = remotes.quizzes.basePath;
const models = remotes.models.basePath;
const id = encodeURIComponent;

export const links = {
  chapters,
  chapter: (chapterId: string, subchapterId?: string | null) =>
    `${chapters}/${id(chapterId)}${subchapterId ? `?podkapitola=${id(subchapterId)}` : ''}`,
  editChapter: (chapterId: string) => `${chapters}/${id(chapterId)}/upravit`,
  courses: `${chapters}/kurzy`,
  course: (courseId: string) => `${chapters}/kurzy/${id(courseId)}`,
  newCourse: `${chapters}/kurzy/novy`,
  model: (modelId: string) => `${models}/${id(modelId)}`,
  newChapter: `${chapters}/novy`,
  newModel: `${models}/novy`,
  quizzes,
  /** The filtered lists of "Vyžaduje pozornost" (NAV-010): the remotes' filter `?problemy=1` (hasIssues=true). */
  quizIssues: `${quizzes}?problemy=1`,
  chapterIssues: `${chapters}?problemy=1`,
  quiz: (quizId: string) => `${quizzes}/${id(quizId)}`,
  attempt: (quizId: string) => `${quizzes}/${id(quizId)}/pokus`,
  editQuiz: (quizId: string) => `${quizzes}/${id(quizId)}/upravit`,
  newQuiz: `${quizzes}/novy`,
  quizResults: (quizId: string) => `${quizzes}/${id(quizId)}/vysledky`,
  myResults: `${quizzes}/vysledky`,
  result: (resultId: string) => `${quizzes}/vysledky/${id(resultId)}`,
};
