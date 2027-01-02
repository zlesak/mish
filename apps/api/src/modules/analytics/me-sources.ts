import type { Principal } from '@mish/service-kit';

/** A texture question of one of the caller's results: which model and texture it asked about (no colour, no name). */
export interface ResultTextureQuestion {
  readonly questionId: string;
  readonly modelId: string;
  readonly textureId: string;
}

/**
 * What "Moje studium" (AN-6, ADR 0008 R76) needs from the other modules, as an interface `analytics` owns (AR-03, AR-06).
 * The real one composes the ports and public APIs of `chapters`, `quizzes`, `assessment` and `models`
 * (me-sources.impl.ts); tests give a fake. Everything about the caller is asked with the caller's own principal, and
 * nothing here takes a user id from a request.
 */
export abstract class StudentAnalyticsSources {
  /** The caller's chapters in progress and completed, from the reading progress `chapters` owns (only chapters they may read now). */
  abstract readingCounts(principal: Principal): Promise<{ readonly inProgress: number; readonly completed: number }>;
  /** Name and current chapter of the quizzes that exist now; a deleted quiz is absent. */
  abstract quizzes(
    quizIds: readonly string[],
  ): Promise<ReadonlyMap<string, { readonly name: string; readonly chapterId: string | null }>>;
  /** id → name of the chapters among `chapterIds` the caller may read now (a chapter they may not read is absent, D7). */
  abstract readableChapters(principal: Principal, chapterIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * The texture questions of the caller's own results of the given attempts, ONLY of those results that may show the
   * correct answers (R47, AN-032): a quiz that may not has no entry at all. This is the one gate that keeps an area name
   * from becoming the answer key.
   */
  abstract revealedTextureQuestions(
    principal: Principal,
    picks: readonly { readonly quizId: string; readonly attempt: number }[],
  ): Promise<ReadonlyMap<string, readonly ResultTextureQuestion[]>>;
  /**
   * Quiz id → whether the caller's own result of that attempt passed, and the limit the attempt started with (ASM-075); an
   * attempt without a stored result has no entry.
   */
  abstract passedResults(
    principal: Principal,
    picks: readonly { readonly quizId: string; readonly attempt: number }[],
  ): Promise<ReadonlyMap<string, { readonly passed: boolean; readonly passPercent: number }>>;
  /** Colour → area name of one texture in the model's current version; null = the model or the texture has no names. */
  abstract areaNames(modelId: string, textureId: string): Promise<ReadonlyMap<string, string> | null>;
  /** id → name of the models among `modelIds` (any state, no authorization: the caller already met them in a quiz). */
  abstract modelNames(modelIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}
