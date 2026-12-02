// Ports of the `models` module (AR-03, AR-06): DI tokens (abstract classes) that other modules implement, so `models`
// depends on interfaces it owns. `quizzes`, `chapters` and `assessment` all import `models` (directly or through
// `quizzes`), so `models` cannot import them back: each one provides its port from a small @Global module of its own
// that reads only its own collection (the pattern of search/search-index.module.ts). The TS and Nest imports keep
// going one way; module-graph.test.ts proves the module graph has no cycle.
//
// The ports are injected @Optional() and every reader fails closed when one is missing (a test that builds only
// ModelsModule): no older file is downloadable and the impact preview refuses rather than report "no impact".
import type { ModelAreas } from './public-api';

// ------------------------------------------------------------------------------------------- quizzes (R63, MOD-019)

/** One texture question of a quiz over the model. `areaColor` is the answer key: server memory only, never returned. */
export interface ModelTextureQuestion {
  readonly questionId: string;
  /** Position in the quiz, from 1. */
  readonly number: number;
  readonly textureId: string;
  readonly areaColor: string;
}

export interface ModelQuizUse {
  readonly quizId: string;
  readonly name: string;
  readonly questions: readonly ModelTextureQuestion[];
}

/** `quizzes` implements it (quizzes/model-questions.ts): the texture questions of every quiz over a model. */
export abstract class ModelQuizQuestions {
  /** Quizzes (any state) with at least one texture question over `modelId`, each with those questions only. */
  abstract textureQuestionsUsing(modelId: string): Promise<readonly ModelQuizUse[]>;
}

// ------------------------------------------------------------------------------------------ chapters (R63, MOD-019)

export interface ChapterAreaLinkLoss {
  readonly chapterId: string;
  readonly name: string | null;
  /** Area links (`mark.texture-link`) to the model that resolve with `before` and not with `after`; ≥ 1. */
  readonly links: number;
}

/** `chapters` implements it (chapters/model-area-links.ts). */
export abstract class ModelChapterAreaLinks {
  /** Chapters whose area links to `modelId` would lose their target when the model's areas go from before to after. */
  abstract areaLinksLost(
    modelId: string,
    before: ModelAreas,
    after: ModelAreas,
  ): Promise<readonly ChapterAreaLinkLoss[]>;
}

// ---------------------------------------------------------------------------------- assessment (R64, FILE-028, S8)

/** `assessment` implements it (assessment/snapshot-files.ts): the matrix condition `attempt-snapshot`. */
export abstract class AttemptSnapshotFiles {
  /**
   * Whether an attempt or a result of `sub` has, in the model snapshot of a texture question over `modelId`, the file
   * `fileId` (the viewer file or a texture file). Reads only; no authorization (the models loader asks for the caller).
   */
  abstract hasSnapshotFile(sub: string, modelId: string, fileId: string): Promise<boolean>;
}
