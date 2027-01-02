import type { ModelArea } from '../publish/index.js';
import type { Item, Question, TextureClickQuestion } from '../types/index.js';

/** One texture of the model as the viewer loads it (contract AttemptModel). */
export interface TextureFile {
  readonly textureId: string;
  readonly textureFileId: string;
  /** The texture shown first. */
  readonly isPrimary: boolean;
}

/** Model data for the student's viewer (R43 getModelForQuiz): files and version, never CSV or area names (S3). */
export interface StudentModel {
  readonly modelId: string;
  readonly textureId: string;
  readonly fileId: string;
  readonly version: number;
  readonly textures: readonly TextureFile[];
}

/** What the module passes per model: getModelForQuiz (files, version) + getAreas (texture id → areas). */
export interface ModelRef {
  readonly fileId: string;
  readonly version: number;
  readonly textures: readonly TextureFile[];
  readonly areas: Readonly<Record<string, readonly ModelArea[]>>;
}

export type SnapshotTextureQuestion = TextureClickQuestion & {
  readonly model: StudentModel;
  /**
   * The texture's areas at the start of the attempt, one per colour (#42 minimum: frozen in the snapshot). Server only:
   * the stable id grades the answer (ASM-068) and the name is what a result over this model version shows (MOD-033);
   * neither ever reaches the student's `letters` (R50).
   */
  readonly areas: readonly ModelArea[];
};
export type SnapshotQuestion = Exclude<Question, TextureClickQuestion> | SnapshotTextureQuestion;

/** The quiz as the attempt froze it, WITH the key (server only: stored in the attempt, never serialized out). */
export interface AttemptSnapshot {
  readonly questions: readonly SnapshotQuestion[];
  readonly maxScore: number;
}

/** A letter as the student gets it (R50): only the letter and the colour the viewer selects by. */
export interface LetterColor {
  readonly letter: string;
  readonly color: string;
}

/** A letter of the stored plan: also the stable id of its area (server only, ASM-068). */
export interface PlanLetter extends LetterColor {
  readonly areaId: string;
}

/** Per question of the attempt: the shuffled item order (ordering items, matching right column) and letters (R50). */
export interface QuestionPlan {
  readonly questionId: string;
  readonly order?: readonly string[];
  readonly letters?: readonly PlanLetter[];
}
export interface AttemptPlan {
  readonly questions: readonly QuestionPlan[];
}

interface StudentBase {
  readonly questionId: string;
  /** Position in the attempt, from 1 (navigation by number, QZ-011 style). */
  readonly number: number;
  readonly questionText: string;
  readonly points: number;
}
/** A question as the student gets it in the attempt and in the result: no key, nothing derivable from it (R41, S1-S3). */
export type StudentQuestion =
  | (StudentBase & { readonly type: 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE'; readonly options: readonly Item[] })
  | (StudentBase & { readonly type: 'OPEN_TEXT'; readonly placeholder?: string; readonly requireDiacritics?: boolean })
  | (StudentBase & { readonly type: 'ORDERING'; readonly items: readonly Item[] })
  | (StudentBase & {
      readonly type: 'MATCHING';
      readonly leftItems: readonly Item[];
      readonly rightItems: readonly Item[];
    })
  | (StudentBase & {
      readonly type: 'TEXTURE_CLICK';
      readonly model: StudentModel;
      readonly letters: readonly LetterColor[];
    });
