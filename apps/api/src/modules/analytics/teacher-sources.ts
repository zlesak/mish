/** One texture question of a quiz over a model (the answer key stays with `quizzes`; analytics reads colours from the statements). */
export interface TextureQuestionRef {
  readonly quizId: string;
  readonly questionId: string;
  readonly textureId: string;
}

/**
 * What the teacher's aggregates (AN-5: chapter reach, problem areas of a model, study and result of a quiz) need from the
 * other modules, as an interface `analytics` owns (AR-03, AR-06). The real one composes the ports and public APIs of
 * `chapters`, `models`, `quizzes` and `assessment` (teacher-sources.impl.ts); tests give a fake. Nothing here authorizes:
 * the loaders turn the owners into matrix facts and the guard decides.
 */
export abstract class TeacherAnalyticsSources {
  /** The owner and the current subchapters (outline order) of a chapter; null = no such chapter. */
  abstract chapter(
    chapterId: string,
  ): Promise<{ ownerId: string | null; subchapters: readonly { id: string; title: string }[] } | null>;
  /** The current owner of a model; null = no such model. */
  abstract modelOwner(modelId: string): Promise<{ ownerId: string | null } | null>;
  /** The quiz's current (after its deletion the last) owner, the `quiz-owner` fact; null = nobody knows the quiz. */
  abstract quizOwnership(quizId: string): Promise<{ ownerId: string | null } | null>;
  /** The chapter a quiz belongs to now; null = none (or the quiz is gone). */
  abstract quizChapterId(quizId: string): Promise<string | null>;
  /** The texture questions over `modelId` of the quizzes `ownerId` owns now (a foreign teacher's quizzes are not here). */
  abstract ownedTextureQuestions(modelId: string, ownerId: string): Promise<readonly TextureQuestionRef[]>;
  /** Colour → area name of one texture in the model's current version; null = model or texture has no names. */
  abstract areaNames(modelId: string, textureId: string): Promise<ReadonlyMap<string, string> | null>;
}
