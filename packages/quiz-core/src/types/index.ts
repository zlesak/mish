// Domain types of a quiz (ADR 0006 R40-R43, R50). They mirror the intended contract (docs/api/quiz.yaml, M3-1):
// discriminator `type`, items as `{ itemId, text }`, the answer key as the question's `key` property. The modules map
// the generated API types onto these 1:1 (M3-4, M3-5). Everything is readonly (KD-04).

export const QUESTION_TYPES = [
  'SINGLE_CHOICE',
  'MULTIPLE_CHOICE',
  'OPEN_TEXT',
  'MATCHING',
  'ORDERING',
  'TEXTURE_CLICK',
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
export const isQuestionType = (v: unknown): v is QuestionType => (QUESTION_TYPES as readonly unknown[]).includes(v);

/** An option, an ordering item or one side of a matching pair. `itemId` is server-assigned and opaque (R41). */
export interface Item {
  readonly itemId: string;
  readonly text: string;
}

interface QuestionBase {
  readonly questionId: string;
  readonly questionText: string;
  readonly points: number;
  /** QZ-094: the subchapter of the quiz's chapter that explains it (its level-1 heading block id); absent = none. */
  readonly subchapterId?: string;
}

export interface SingleChoiceQuestion extends QuestionBase {
  readonly type: 'SINGLE_CHOICE';
  readonly options: readonly Item[];
  readonly key: { readonly correctItemId: string };
}
export interface MultipleChoiceQuestion extends QuestionBase {
  readonly type: 'MULTIPLE_CHOICE';
  readonly options: readonly Item[];
  readonly key: { readonly correctItemIds: readonly string[] };
}
export interface OpenTextQuestion extends QuestionBase {
  readonly type: 'OPEN_TEXT';
  /** The teacher's hint at the student's field (plain text, at most 500); absent without one. Not part of the key. */
  readonly placeholder?: string;
  /** QZ-092: diacritics count; absent = off. Said to the student, so not part of the key. */
  readonly requireDiacritics?: boolean;
  /** R40: `exactMatch` is required, it has no implicit meaning. */
  readonly key: { readonly acceptableAnswers: readonly string[]; readonly exactMatch: boolean };
}
export interface MatchingQuestion extends QuestionBase {
  readonly type: 'MATCHING';
  readonly leftItems: readonly Item[];
  readonly rightItems: readonly Item[];
  /** left itemId → right itemId (R41). */
  readonly key: { readonly correctMatches: Readonly<Record<string, string>> };
}
export interface OrderingQuestion extends QuestionBase {
  readonly type: 'ORDERING';
  readonly items: readonly Item[];
  /** itemIds in the correct order (R41). */
  readonly key: { readonly correctOrder: readonly string[] };
}
export interface TextureClickQuestion extends QuestionBase {
  readonly type: 'TEXTURE_CLICK';
  readonly modelId: string;
  /** The texture's stable id (`Texture.id`, R43; ADR 0009 R88, MOD-029). */
  readonly textureId: string;
  /** The stable id of the correct area (`TextureArea.areaId`, QZ-048): a recolour or rename keeps the key valid. */
  readonly key: { readonly areaId: string };
}

export type Question =
  | SingleChoiceQuestion
  | MultipleChoiceQuestion
  | OpenTextQuestion
  | MatchingQuestion
  | OrderingQuestion
  | TextureClickQuestion;

/** A normalized quiz as the server stores it (with the key). Server-side fields (ids, owner, version) are the module's. */
export interface Quiz {
  readonly name: string;
  readonly description: string;
  readonly chapterId: string | null;
  /** Minutes, 0 = no limit (QZ-002, R42). */
  readonly timeLimit: number;
  /** `null` = unlimited (R44). */
  readonly maxAttempts: number | null;
  readonly showCorrectAnswers: boolean;
  /** Per cent of the points needed to pass, 1–100 (#1021); a quiz stored without it has `passPercentOf`'s 60. */
  readonly passPercent?: number;
  /** QZ-093: the instant the quiz is to be done by (UTC, ISO 8601); absent or null = none. */
  readonly dueAt?: string | null;
  /** QZ-093: after `dueAt` no new attempt starts; absent = the date only informs. */
  readonly closeAfterDue?: boolean;
  readonly questions: readonly Question[];
}

/** Input as a client writes it: ids may be missing, the key may be missing or wrong (validateQuiz reports it). */
export type ItemInput = { readonly itemId?: string | null; readonly text: string };
type Loose<Q> = Omit<Q, 'questionId' | 'key' | 'options' | 'items' | 'leftItems' | 'rightItems'> & {
  readonly questionId?: string | null;
  readonly key?: Partial<Q extends { key: infer K } ? K : never> | null;
};
export type QuestionInput =
  | (Loose<SingleChoiceQuestion> & { readonly options: readonly ItemInput[] })
  | (Loose<MultipleChoiceQuestion> & { readonly options: readonly ItemInput[] })
  | Loose<OpenTextQuestion>
  | (Loose<MatchingQuestion> & { readonly leftItems: readonly ItemInput[]; readonly rightItems: readonly ItemInput[] })
  | (Loose<OrderingQuestion> & { readonly items: readonly ItemInput[] })
  | Loose<TextureClickQuestion>;

export interface QuizInput {
  readonly name: string;
  readonly description?: string | null;
  readonly chapterId?: string | null;
  readonly timeLimit?: number | null;
  readonly maxAttempts?: number | null;
  readonly showCorrectAnswers?: boolean;
  readonly passPercent?: number;
  readonly dueAt?: string | null;
  readonly closeAfterDue?: boolean;
  readonly questions: readonly QuestionInput[];
}

/**
 * What normalizeQuiz returns: tidied and with ids, but NOT validated. Every field is `unknown`, so it cannot be passed
 * where a Quiz is expected; it is one only when validateQuiz finds nothing (parseQuiz does both).
 */
export type NormalizedQuiz = { readonly [Field in keyof Quiz]: unknown };

/**
 * One validation or check finding: a JSON Pointer into the quiz body, a code for the text catalogue (FE-06) and
 * params. Inside a question `params.question` is its position from 1 (QZ-011). Becomes `ProblemFieldError`.
 */
export interface Finding {
  readonly pointer: string;
  readonly code: string;
  readonly params?: Readonly<Record<string, string | number>>;
}

/** A student's answer (R41, R50). `type` must equal the question's type (ASM-037). */
export type Answer =
  | { readonly type: 'SINGLE_CHOICE'; readonly itemId: string }
  | { readonly type: 'MULTIPLE_CHOICE'; readonly itemIds: readonly string[] }
  | { readonly type: 'OPEN_TEXT'; readonly text: string }
  | { readonly type: 'MATCHING'; readonly matches: Readonly<Record<string, string>> }
  | { readonly type: 'ORDERING'; readonly order: readonly string[] }
  | { readonly type: 'TEXTURE_CLICK'; readonly letter: string };

/**
 * The key in the student's terms (same shapes as the answer; the texture key as the attempt's letter, in a result with
 * the area's name), R47.
 */
export type CorrectAnswer =
  | { readonly type: 'SINGLE_CHOICE'; readonly itemId: string }
  | { readonly type: 'MULTIPLE_CHOICE'; readonly itemIds: readonly string[] }
  | { readonly type: 'OPEN_TEXT'; readonly acceptableAnswers: readonly string[]; readonly exactMatch: boolean }
  | { readonly type: 'MATCHING'; readonly matches: Readonly<Record<string, string>> }
  | { readonly type: 'ORDERING'; readonly order: readonly string[] }
  | { readonly type: 'TEXTURE_CLICK'; readonly letter: string; readonly areaName?: string };
