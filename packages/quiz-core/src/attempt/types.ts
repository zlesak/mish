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

/** What the module passes per model: getModelForQuiz (files, version) + getAreas (texture id → colours). */
export interface ModelRef {
  readonly fileId: string;
  readonly version: number;
  readonly textures: readonly TextureFile[];
  readonly areas: Readonly<Record<string, readonly string[]>>;
}

export type SnapshotTextureQuestion = TextureClickQuestion & {
  readonly model: StudentModel;
  /** Area colours of the texture at the start of the attempt (#42 minimum: frozen in the snapshot). */
  readonly areaColors: readonly string[];
};
export type SnapshotQuestion = Exclude<Question, TextureClickQuestion> | SnapshotTextureQuestion;

/** The quiz as the attempt froze it, WITH the key (server only: stored in the attempt, never serialized out). */
export interface AttemptSnapshot {
  readonly questions: readonly SnapshotQuestion[];
  readonly maxScore: number;
}

export interface LetterColor {
  readonly letter: string;
  readonly color: string;
}

/** Per question of the attempt: the shuffled item order (ordering items, matching right column) and letters (R50). */
export interface QuestionPlan {
  readonly questionId: string;
  readonly order?: readonly string[];
  readonly letters?: readonly LetterColor[];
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
  | (StudentBase & { readonly type: 'OPEN_TEXT' })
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
