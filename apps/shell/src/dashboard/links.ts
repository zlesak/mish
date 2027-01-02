import { remotes } from '../remotes';

/**
 * Links of the overview into the remotes. The shell does not import a remote's `routes.ts` (MF-02/MF-03), so the
 * templates are repeated here and `links.test.ts` pins every one of them against the remote's route list.
 */
const chapters = remotes.chapters.basePath;
const courses = remotes.courses.basePath;
const quizzes = remotes.quizzes.basePath;
const models = remotes.models.basePath;
const id = encodeURIComponent;

export const links = {
  chapters,
  chapter: (chapterId: string, subchapterId?: string | null) =>
    `${chapters}/${id(chapterId)}${subchapterId ? `?subchapter=${id(subchapterId)}` : ''}`,
  editChapter: (chapterId: string) => `${chapters}/${id(chapterId)}/edit`,
  models,
  courses,
  course: (courseId: string) => `${courses}/${id(courseId)}`,
  newCourse: `${courses}/new`,
  joinCourse: `${courses}/join`,
  /** Where a course's owners are changed. */
  editCourse: (courseId: string) => `${courses}/${id(courseId)}/edit`,
  group: (groupId: string) => `${courses}/groups/${id(groupId)}`,
  model: (modelId: string) => `${models}/${id(modelId)}`,
  /** A model with one of its areas chosen (#1001), by the area's name: the summary has no id of it. */
  modelArea: (modelId: string, areaName: string) => `${models}/${id(modelId)}?area=${encodeURIComponent(areaName)}`,
  newChapter: `${chapters}/new`,
  newModel: `${models}/new`,
  quizzes,
  /** The lists in the order of the overview's blocks, newest first. */
  newestChapters: `${chapters}?sort=updated`,
  newestQuizzes: `${quizzes}?sort=updated`,
  myChapterDrafts: `${chapters}?scope=mine-drafts&sort=updated`,
  myQuizDrafts: `${quizzes}?scope=mine-drafts&sort=updated`,
  /** The filtered lists of "Vyžaduje pozornost" (NAV-010): the remotes' filter `?issues=1` (hasIssues=true). */
  quizIssues: `${quizzes}?issues=1`,
  chapterIssues: `${chapters}?issues=1`,
  quiz: (quizId: string) => `${quizzes}/${id(quizId)}`,
  attempt: (quizId: string) => `${quizzes}/${id(quizId)}/attempt`,
  editQuiz: (quizId: string) => `${quizzes}/${id(quizId)}/edit`,
  newQuiz: `${quizzes}/new`,
  quizResults: (quizId: string) => `${quizzes}/${id(quizId)}/results`,
  myResults: `${quizzes}/results`,
  result: (resultId: string) => `${quizzes}/results/${id(resultId)}`,
};
