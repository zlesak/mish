// Ports of the `quizzes` module: DI tokens (abstract classes) it owns and that QuizzesModule provides from other
// modules, so tests can replace them and `quizzes` never imports those modules' internals (AR-03, AR-06).

/**
 * changeQuizOwner (#113, ADR 0005 R32, QZ-044): the new owner must be a known user with the teacher role.
 * QuizzesModule provides it from the `users` module (UsersPublicApi.isTeacher).
 */
export abstract class QuizOwnerDirectory {
  abstract isTeacher(sub: string): Promise<boolean>;
}
