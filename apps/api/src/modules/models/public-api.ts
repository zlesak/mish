import type { Principal } from '@mish/service-kit';

// Public API of the `models` module for other modules (AR-03, ADR 0005 R25/R27). `chapters` reads it synchronously
// when it publishes a chapter (CH: only published models, MODEL_NOT_PUBLISHED) and when it checks area links (#49,
// `checkChapter` → `AreaIndex` of @mish/content). Signatures are a contract with M2-5: change only via the orchestrator.

/** A published model as `chapters` needs it for publishing and for the chapter check. */
export interface PublishedModelRef {
  readonly id: string;
  readonly name: string;
  /** Model version after its last write (MOD-018). */
  readonly version: number;
}

/** An area of a texture with its stable id (model.yaml `TextureArea`, ADR 0009 R88, MOD-030). */
export interface ModelArea {
  readonly areaId: string;
  /** `#rrggbb`, lower case; unique within the texture. */
  readonly color: string;
  readonly name: string;
}

/**
 * Areas of one model for the chapter check, the quiz checks and the attempt snapshot: texture id (the stable
 * `Texture.id` in `getModel`) → its areas in CSV order (other textures only, FILE-011). `chapters` maps it to one
 * entry of `AreaIndex` from @mish/content (the area ids); quiz-core takes it as it is (`ModelCheckRef.areas`).
 */
export type ModelAreas = Readonly<Record<string, readonly ModelArea[]>>;

/**
 * A model's files for the quiz player (ADR 0006 R43, `getModelForQuiz`): the entity id, the file the viewer loads
 * (`viewerFileId` before the original), the textures with their file ids and which one is shown first, and the model
 * version. Never the CSV, area names or texture names (S3): the attempt snapshot copies this as it is.
 */
export interface ModelForQuiz {
  readonly modelId: string;
  readonly version: number;
  readonly fileId: string;
  readonly textures: readonly {
    readonly textureId: string;
    readonly textureFileId: string;
    readonly isPrimary: boolean;
  }[];
}

/**
 * Injectable from `ModelsModule` (import `ModelsModule` and inject `ModelsPublicApi`). Both methods read primary data,
 * never a projection, and do no authorization: the caller has already authorized its own operation.
 */
export abstract class ModelsPublicApi {
  /**
   * Published models among `ids`, in the order of `ids`, duplicates once. A model that does not exist, is a draft or
   * is still processing (`processingState: processing` on its first upload) is left out; the caller compares the
   * result with its ids to name the missing ones (MODEL_NOT_PUBLISHED). Invalid id strings are left out, not thrown.
   */
  abstract getPublishedModels(ids: readonly string[]): Promise<readonly PublishedModelRef[]>;

  /**
   * Areas of a model in any state (draft too: the teacher may link areas of a draft model in a draft chapter, the
   * publish step checks publication separately). `null` = the model does not exist (or the id is invalid).
   */
  abstract getAreas(modelId: string): Promise<ModelAreas | null>;

  /**
   * Ids of models whose name contains `q` (case- and diacritic-insensitive substring, any state), for the
   * `listChapters?modelName=` filter. At most `limit` ids (default and maximum MODEL_NAME_SEARCH_LIMIT = 200), newest
   * first. No authorization: the caller only filters chapters it may read by these ids, so a draft's name never leaks.
   * A blank `q` returns [].
   */
  abstract findModelIdsByName(q: string, limit?: number): Promise<readonly string[]>;

  /**
   * id → name of existing models among `ids`, any state; missing or invalid ids are left out. For
   * `422 MODEL_NOT_PUBLISHED` `params.models` ({ id, name }), which only the chapter's editor sees.
   */
  abstract getModelNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;

  /**
   * modelId → id of its picture (MOD-041), for the lists of another module: only of the models `principal` may read,
   * by the rules of `downloadModelPicture` (a student: published ones). A model without a picture, one she may not
   * read, a missing one and an invalid id are all left out alike.
   */
  abstract getPictureIds(principal: Principal, ids: readonly string[]): Promise<ReadonlyMap<string, string>>;

  /**
   * R43: files of one model for an attempt (`quizzes` builds the snapshot input with it, `assessment` stores it). Any
   * state, no authorization: the caller decides publication with `getPublishedModels`. `null` = the model does not
   * exist, has no files yet (first processing) or the id is invalid.
   */
  abstract getModelForQuiz(modelId: string): Promise<ModelForQuiz | null>;
}

/** Bound of `findModelIdsByName`. */
export const MODEL_NAME_SEARCH_LIMIT = 200;
