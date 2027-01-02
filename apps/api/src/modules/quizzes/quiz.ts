import { z } from 'zod';
import { SUBJECT_MAX_LENGTH, subjectSchema, type LastSave } from '@mish/service-kit';
import { passPercentOf, type Finding, type Item, type Question, type Quiz } from '@mish/quiz-core';
import { queryText } from '../../shared/query-text';
import { queryValues } from '../../shared/query-values';

/**
 * The quiz resource (docs/api/quiz.yaml, ADR 0006 R40–R43, R49). The stored questions are the normalized and valid
 * `@mish/quiz-core` questions WITH the answer key (`key`). Collections carry the module prefix (AR-02).
 *
 * Key safety (S1, S2, S11): only `toWithAnswersView` serializes the key and the author order; `toQuizView` builds the
 * key-free questions by whitelist and orders ordering items and the matching right column by itemId (QZ-045);
 * `toQuickView` has no questions at all. Events and audit records carry ids and names only.
 */
export const QUIZZES_COLLECTION = 'quizzes_quizzes';
/**
 * One small document per chapter a quiz was linked to (QZ-031 race guard): a quiz write that links a chapter touches
 * it in its transaction, the ChapterDeleted consumer marks it deleted in its own. The two write the same document, so
 * they conflict and one retries: a quiz can never stay linked to a deleted chapter (tombstone, docs/events.md).
 */
export const CHAPTER_GUARDS_COLLECTION = 'quizzes_chapters';

export type PublicationState = 'draft' | 'published';

export interface QuizDocument {
  _id: string;
  name: string;
  /** Lower case, no diacritics: sorting by name and the name search (SRC-009, SRC-008). */
  nameKey: string;
  description: string;
  chapterId: string | null;
  /** QZ-004: the chapter's name when the quiz was saved; null without a chapter. */
  chapterName: string | null;
  timeLimit: number;
  maxAttempts: number | null;
  showCorrectAnswers: boolean;
  /** #1021: missing on a quiz stored without it = 60 (`passPercentOf`). */
  passPercent?: number;
  /** QZ-093: the instant the quiz is to be done by; missing or null = none. */
  dueAt?: Date | null;
  /** QZ-093: no new attempt after `dueAt`. */
  closeAfterDue?: boolean;
  questions: Question[];
  /** Derived (quizModelIds): models of the texture questions, distinct, in question order. */
  modelIds: string[];
  questionCount: number;
  maxScore: number;
  hasTextureQuestion: boolean;
  state: PublicationState;
  /** D6: permissions use ownerId; creatorId is the historical author. */
  ownerId: string | null;
  creatorId: string;
  creatorName: string | null;
  /** `creatorName` folded like nameKey: the author filter and sort without diacritics. */
  creatorNameKey: string;
  created: Date;
  updated: Date;
  /** QZ-033: optimistic locking, 1 for a new quiz, +1 on every write. */
  version: number;
  /** Who wrote `version` (named in a save conflict); absent where nobody did. */
  lastSave?: LastSave;
  /**
   * QZ-049 (PV-8): the number of findings of `issues` (the detail's check, QZ-043), stored. Written by the quiz's own
   * writes and by the model-event consumer (issue-projection.ts); `hasIssues=true` lists `issueCount > 0`. Missing on a
   * document written before PV-8 = 0 (D8: no data to backfill).
   */
  issueCount?: number;
  /**
   * A counter the model-event consumer bumps on every quiz it recomputes, so that recomputation and a concurrent write
   * of a quiz it sees conflict on the document. A write that newly adds the quiz to a model is not seen by the
   * consumer; that race is closed by the guard of the model (`QUIZ_ISSUE_MODELS_COLLECTION`, shared/issue-guard.ts).
   * Not part of any view.
   */
  issueSync?: number;
}

/**
 * One document per model for the quizzes' projection of problems (QZ-049): the newest model `version` the consumer
 * applied (issue-projection.ts), and the document every quiz write touches first (shared/issue-guard.ts), so that a
 * write and a consumer of the same model always conflict.
 */
export const QUIZ_ISSUE_MODELS_COLLECTION = 'quizzes_issue_models';

export interface ChapterGuardDocument {
  _id: string;
  deleted?: boolean;
  /** The ChapterDeleted tombstone version. */
  version?: number;
  touched?: Date;
}

/** The quiz-core quiz of a stored document (the key included; never serialized as is). */
export function toCoreQuiz(doc: QuizDocument): Quiz {
  return {
    name: doc.name,
    description: doc.description,
    chapterId: doc.chapterId,
    timeLimit: doc.timeLimit,
    maxAttempts: doc.maxAttempts,
    showCorrectAnswers: doc.showCorrectAnswers,
    passPercent: passPercentOf(doc.passPercent),
    ...(doc.dueAt ? { dueAt: doc.dueAt.toISOString(), closeAfterDue: doc.closeAfterDue === true } : {}),
    questions: doc.questions,
  };
}

// ------------------------------------------------------------------------------------------------------------- views

export interface QuickQuizView {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly creatorId: string;
  readonly creatorName: string | null;
  readonly created: string;
  readonly updated: string;
  readonly version: number;
  readonly ownerId: string | null;
  readonly state: PublicationState;
  readonly chapterId: string | null;
  readonly chapterName: string | null;
  readonly timeLimit: number;
  readonly maxAttempts: number | null;
  readonly showCorrectAnswers: boolean;
  readonly passPercent: number;
  readonly dueAt: string | null;
  readonly closeAfterDue: boolean;
  /** QZ-093: `dueAt` is over by the server's clock at this read. */
  readonly pastDue: boolean;
  readonly questionCount: number;
  readonly maxScore: number;
  readonly hasTextureQuestion: boolean;
  /** Only in the lists (QZ-047, QZ-049): the stored number of findings, for those `quiz.list-issues` allows. */
  readonly issueCount?: number;
  /** Only in `listQuizzes` (QZ-095): the caller's own limit where it differs from `timeLimit`; 0 = none. */
  readonly ownTimeLimit?: number;
}

/** QZ-093: the instant itself still counts, the millisecond after it does not. */
export const isPastDue = (dueAt: Date | null | undefined, now: Date): boolean =>
  !!dueAt && now.getTime() > dueAt.getTime();

/** QuickQuiz: list, summary, state changes. No questions, nothing of the key. */
export function toQuickView(doc: Omit<QuizDocument, 'questions'>, now: Date = new Date()): QuickQuizView {
  return {
    id: doc._id,
    name: doc.name,
    description: doc.description,
    creatorId: doc.creatorId,
    creatorName: doc.creatorName,
    created: doc.created.toISOString(),
    updated: doc.updated.toISOString(),
    version: doc.version,
    ownerId: doc.ownerId,
    state: doc.state,
    chapterId: doc.chapterId,
    chapterName: doc.chapterName,
    timeLimit: doc.timeLimit,
    maxAttempts: doc.maxAttempts,
    showCorrectAnswers: doc.showCorrectAnswers,
    passPercent: passPercentOf(doc.passPercent),
    dueAt: doc.dueAt?.toISOString() ?? null,
    closeAfterDue: doc.closeAfterDue === true,
    pastDue: isPastDue(doc.dueAt, now),
    questionCount: doc.questionCount,
    maxScore: doc.maxScore,
    hasTextureQuestion: doc.hasTextureQuestion,
  };
}

const copyItems = (list: readonly Item[]): Item[] => list.map((i) => ({ itemId: i.itemId, text: i.text }));
/** QZ-045: by itemId (server-random, R41), code-unit order – independent of the author order and of the locale. */
const byItemId = (list: readonly Item[]): Item[] =>
  copyItems(list).sort((a, b) => (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));

/** `Question` of quiz.yaml (getQuiz): no key, ordering items and the matching right column sorted by itemId. */
export function questionWithoutKey(q: Question): Record<string, unknown> {
  const base = { questionId: q.questionId, type: q.type, questionText: q.questionText, points: q.points };
  switch (q.type) {
    case 'SINGLE_CHOICE':
    case 'MULTIPLE_CHOICE':
      // R41: options keep the author order ("a) … d) všechny"); the key is a separate id, not a position.
      return { ...base, options: copyItems(q.options) };
    case 'OPEN_TEXT':
      return { ...base, placeholder: q.placeholder ?? '', ...(q.requireDiacritics ? { requireDiacritics: true } : {}) };
    case 'ORDERING':
      return { ...base, items: byItemId(q.items) };
    case 'MATCHING':
      return { ...base, leftItems: copyItems(q.leftItems), rightItems: byItemId(q.rightItems) };
    case 'TEXTURE_CLICK':
      return { ...base, modelId: q.modelId, textureId: q.textureId };
  }
}

/** `QuestionWithKey` of quiz.yaml (owner and admin): author order and the key with its `type`. */
export function questionWithKey(q: Question): Record<string, unknown> {
  const base = {
    questionId: q.questionId,
    type: q.type,
    questionText: q.questionText,
    points: q.points,
    ...(q.subchapterId === undefined ? {} : { subchapterId: q.subchapterId }),
  };
  switch (q.type) {
    case 'SINGLE_CHOICE':
      return { ...base, options: copyItems(q.options), key: { type: q.type, correctItemId: q.key.correctItemId } };
    case 'MULTIPLE_CHOICE':
      return {
        ...base,
        options: copyItems(q.options),
        key: { type: q.type, correctItemIds: [...q.key.correctItemIds] },
      };
    case 'OPEN_TEXT':
      return {
        ...base,
        placeholder: q.placeholder ?? '',
        ...(q.requireDiacritics ? { requireDiacritics: true } : {}),
        key: { type: q.type, acceptableAnswers: [...q.key.acceptableAnswers], exactMatch: q.key.exactMatch },
      };
    case 'ORDERING':
      return { ...base, items: copyItems(q.items), key: { type: q.type, correctOrder: [...q.key.correctOrder] } };
    case 'MATCHING':
      return {
        ...base,
        leftItems: copyItems(q.leftItems),
        rightItems: copyItems(q.rightItems),
        key: { type: q.type, correctMatches: Object.fromEntries(Object.entries(q.key.correctMatches)) },
      };
    case 'TEXTURE_CLICK':
      return {
        ...base,
        modelId: q.modelId,
        textureId: q.textureId,
        key: { type: q.type, areaId: q.key.areaId },
      };
  }
}

/** `Quiz` (getQuiz, teacher/admin): questions without the key (QZ-038, QZ-045) and the model check (R43). */
export function toQuizView(doc: QuizDocument, issues: readonly Finding[]) {
  return { ...toQuickView(doc), questions: doc.questions.map(questionWithoutKey), issues: [...issues] };
}

/** `QuizWithAnswers` (create, update, getQuizWithAnswers: owner teacher and admin only, AUTH-013). */
export function toWithAnswersView(doc: QuizDocument, issues: readonly Finding[]) {
  return { ...toQuickView(doc), questions: doc.questions.map(questionWithKey), issues: [...issues] };
}

/** Fields a list reads: never the questions (and so never the key). */
export const LIST_PROJECTION = { questions: 0, nameKey: 0, creatorNameKey: 0, issueSync: 0 } as const;

export const quizLocation = (id: string): string => `/api/quizzes/${id}`;

// ---------------------------------------------------------------------------------------------------------- inputs

/** common.yaml `Id`. */
export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const expectedVersion = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/**
 * QuizInput: the contract's SHAPE only (400 REQUEST_INVALID with a pointer, QZ-006: a question without `key` is a
 * shape error). No lengths or counts here: the R42 limits are domain rules of `@mish/quiz-core` and answer 422
 * VALIDATION_FAILED with `params.max` (QZ-035). The 1 MiB body limit bounds the work. Unknown keys are dropped (ids,
 * owner, state are the server's). Ids are not pattern-checked: normalizeQuiz re-mints malformed ones (R41, QZ-025).
 */
const itemInput = z.object({ itemId: z.string().nullable().optional(), text: z.string() });
const base = {
  questionId: z.string().nullable().optional(),
  questionText: z.string(),
  points: z.number(),
  subchapterId: idSchema.optional(),
};
/**
 * correctMatches: a plain object of strings, passed on as it is. z.record would silently drop an own `__proto__` key
 * (probed with zod 4); quiz-core reads it with Object.entries, so nothing reaches a prototype.
 */
const stringRecord = z.custom<Record<string, string>>(
  (v) =>
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    Object.getPrototypeOf(v) === Object.prototype &&
    Object.values(v).every((x) => typeof x === 'string'),
  'expected an object of strings',
);
const questionInput = z.discriminatedUnion('type', [
  z.object({
    ...base,
    type: z.literal('SINGLE_CHOICE'),
    options: z.array(itemInput),
    key: z.object({ type: z.literal('SINGLE_CHOICE'), correctItemId: z.string() }),
  }),
  z.object({
    ...base,
    type: z.literal('MULTIPLE_CHOICE'),
    options: z.array(itemInput),
    key: z.object({ type: z.literal('MULTIPLE_CHOICE'), correctItemIds: z.array(z.string()) }),
  }),
  z.object({
    ...base,
    type: z.literal('OPEN_TEXT'),
    // Not an R42 limit: the contract's maxLength as a shape rule.
    placeholder: z.string().max(500).optional(),
    requireDiacritics: z.boolean().optional(),
    // R40: exactMatch is required, a missing value is 400.
    key: z.object({ type: z.literal('OPEN_TEXT'), acceptableAnswers: z.array(z.string()), exactMatch: z.boolean() }),
  }),
  z.object({
    ...base,
    type: z.literal('MATCHING'),
    leftItems: z.array(itemInput),
    rightItems: z.array(itemInput),
    key: z.object({ type: z.literal('MATCHING'), correctMatches: stringRecord }),
  }),
  z.object({
    ...base,
    type: z.literal('ORDERING'),
    items: z.array(itemInput),
    key: z.object({ type: z.literal('ORDERING'), correctOrder: z.array(z.string()) }),
  }),
  z.object({
    ...base,
    type: z.literal('TEXTURE_CLICK'),
    modelId: z.string(),
    textureId: z.string(),
    key: z.object({ type: z.literal('TEXTURE_CLICK'), areaId: z.string() }),
  }),
]);
export type QuestionInputShape = z.infer<typeof questionInput>;

export const quizInputSchema = z.object({
  name: z.string(),
  description: z.string(),
  chapterId: z.string().nullable().optional(),
  timeLimit: z.number(),
  maxAttempts: z.number().nullable(),
  showCorrectAnswers: z.boolean(),
  passPercent: z.number().optional(),
  dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
  closeAfterDue: z.boolean().optional(),
  questions: z.array(questionInput),
});
export type QuizInputShape = z.infer<typeof quizInputSchema>;

export const quizUpdateSchema = quizInputSchema.extend({ version: expectedVersion });
export type QuizUpdateShape = z.infer<typeof quizUpdateSchema>;

export const versionInputSchema = z.object({ version: expectedVersion });
export const ownerChangeSchema = z.object({ ownerId: subjectSchema, version: expectedVersion });
export const deleteQuerySchema = z.object({ version: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });

const dateTime = z.iso.datetime({ offset: true });
export const SORT_FIELDS = ['name', 'created', 'updated', 'description', 'creatorId', 'creatorName'] as const;

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(100).default(10),
  sortBy: z.enum(SORT_FIELDS).default('name'),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
  name: queryText(200).optional(),
  searchText: queryText(200).optional(),
  /** SRC-021: one author or several (repeated parameter). */
  creatorId: queryValues(z.string().max(SUBJECT_MAX_LENGTH)),
  creatorName: queryText(200).optional(),
  createdFrom: dateTime.optional(),
  createdTo: dateTime.optional(),
  updatedFrom: dateTime.optional(),
  updatedTo: dateTime.optional(),
  state: z.enum(['draft', 'published']).optional(),
  /** The current owner; several = any of them (SRC-021). */
  ownerId: queryValues(z.string().max(SUBJECT_MAX_LENGTH)),
  /** SRC-021: quizzes of any of the chapters. */
  chapterId: queryValues(idSchema),
  /** #1020: quizzes with a texture question on any of the models. */
  modelId: queryValues(idSchema),
  /** QZ-047: only `true` filters; `false` is the plain list. Anything else is a 400 naming the parameter. */
  hasIssues: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});
export type ListQuery = z.infer<typeof listQuerySchema>;
