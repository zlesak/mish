/**
 * NAV-008: how many quizzes (state `published`) are published, only the number (the public summary of the landing page). A port of its own,
 * not a method of `QuizzesPublicApi`, so the fakes of that API in other modules' tests stay as they are; no authorization.
 */
export abstract class QuizzesPublishedCount {
  abstract countPublished(): Promise<number>;
}
