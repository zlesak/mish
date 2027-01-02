// Ports of the `assessment` module (AR-03, AR-06): what `assessment` needs from `quizzes`, as an interface it owns.
// The shape is agreed with M3-4 ("PORT OK", wt/runs-m3/M3-4.md "Port for M3-5"); the quizzes module's QuizzesPublicApi
// implements it and AssessmentModule binds the two.
import type { Principal } from '@mish/service-kit';
import type { Finding, Question, Quiz } from '@mish/quiz-core';
import type { ModelRef } from '@mish/quiz-core/attempt';

/** A quiz as a new attempt needs it. Carries the answer key: it stays in server memory and in the attempt snapshot. */
export interface QuizForAttempt {
  readonly quizId: string;
  readonly name: string;
  readonly state: 'draft' | 'published';
  /** Matrix condition chapter-access: a quiz without a chapter = true (Q11 A). */
  readonly chapterAccess: boolean;
  readonly chapterId: string | null;
  readonly chapterName: string | null;
  readonly ownerId: string | null;
  /** The normalized quiz WITH the key (timeLimit, maxAttempts, showCorrectAnswers inside). */
  readonly quiz: Quiz;
  /** Published models only, filled only for a published quiz; a missing one makes the quiz unstartable (R43). */
  readonly models: ReadonlyMap<string, ModelRef>;
  readonly version: number;
  /** checkQuizRefs(…, 'publish') findings; non-empty = QUIZ_NEEDS_REPAIR (R43). */
  readonly issues: readonly Finding[];
}

/**
 * `anyModel`: `models` also of a draft quiz and of unpublished models, for a trial (QZ-081). Only for a caller who may
 * read every model (model.read-published: teacher and admin).
 */
export interface QuizReadOptions {
  readonly anyModel?: boolean;
}

export abstract class QuizzesForAssessment {
  /**
   * QZ-094: the quiz's chapter right now and, by questionId, the subchapter a question names in it; null = the quiz was
   * deleted, has no chapter or names none.
   */
  abstract textPlaces(
    quizId: string,
  ): Promise<{ readonly chapterId: string; readonly subchapters: ReadonlyMap<string, string> } | null>;
  /** null = the quiz does not exist or the principal may not see it (the access of getQuizSummary, D7). */
  abstract getQuizForAttempt(
    quizId: string,
    principal: Principal,
    options?: QuizReadOptions,
  ): Promise<QuizForAttempt | null>;
  /** QZ-095: the limit in minutes of an attempt `sub` would start now; 0 = none. */
  abstract timeLimitFor(quizId: string, sub: string, timeLimit: number): Promise<number>;
  /** QZ-095: the caller's own limit where it differs from the quiz's; null otherwise or for an unseen quiz. */
  abstract ownTimeLimit(quizId: string, principal: Principal): Promise<number | null>;
  /** The quiz's questions right now, WITH the key (server memory only, ASM-080); null = the quiz was deleted. */
  abstract currentQuestions(quizId: string): Promise<readonly Question[] | null>;
  /** The quiz's date right now (QZ-093); null = none, undefined = the quiz was deleted. */
  abstract dueDate(quizId: string): Promise<Date | null | undefined>;
  /** The quiz's showCorrectAnswers right now (R47 "at display time"); null = the quiz was deleted. */
  abstract showCorrectAnswers(quizId: string): Promise<boolean | null>;
}
