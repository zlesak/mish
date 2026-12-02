import { z } from 'zod';
import { LEARNER_KEY_PATTERN } from './learner-key';

/**
 * A learning statement (ADR 0008 R71/R72, PLAN-AN-DETAIL "Společný tvar záznamu"): a compact subset of xAPI, stored in
 * `analytics_statements` and carried in the outbox as the data of `LearningEventRecorded` v1. Every field is a closed
 * format (AN-002): ids, enums, numbers. No `sub`, name, e-mail, IP, User-Agent, no `attemptId`/`resultId` (they would
 * join the record to `assessment_attempts.userId` without the key) and no text a user wrote (an open answer is never
 * here). Unknown fields are refused, so a producer cannot slip one in.
 */
export const LEARNING_EVENT_TYPE = 'LearningEventRecorded';
export const LEARNING_EVENT_VERSION = 1;

export const LEARNING_VERBS = ['experienced', 'completed', 'attempted', 'answered', 'interacted'] as const;
export const LEARNING_OBJECT_TYPES = ['chapter', 'subchapter', 'quiz', 'model', 'model-area'] as const;

/** Ids of chapters, quizzes, questions, items, models, areas (ID_PATTERN of @mish/quiz-core, UUIDs). */
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'an id');
/**
 * A closed answer token: an id (choice, ordering), `id=id` (a matching pair) or `#rrggbb` (the colour of a texture area).
 * Never free text.
 */
export const CLOSED_TOKEN = /^(#[0-9a-f]{6}|[A-Za-z0-9_-]{1,64}(=[A-Za-z0-9_-]{1,64})?)$/;
const token = z.string().regex(CLOSED_TOKEN, 'a closed answer token');
/** Upper bound of a duration: an attempt or a reading never lasts longer than a week. */
const MAX_DURATION_MS = 7 * 24 * 3600 * 1000;
const durationMs = z.number().int().min(0).max(MAX_DURATION_MS);
const gestureCount = z.number().int().min(0).max(100_000);
/** UV of an area click, rounded to 1/256 of the texture (R81). */
const uv = z
  .number()
  .min(0)
  .max(1)
  .refine((n) => Number.isInteger(n * 256), 'rounded to 1/256');

export const MAX_QUESTIONS_PER_STATEMENT = 200;
export const MAX_TOKENS_PER_ANSWER = 100;

const questionResult = z.strictObject({
  id,
  o: z.enum(['correct', 'incorrect', 'unanswered']),
  resp: z.array(token).max(MAX_TOKENS_PER_ANSWER).optional(),
  key: z.array(token).max(MAX_TOKENS_PER_ANSWER).optional(),
  lastMs: durationMs.optional(),
  off: z.literal(true).optional(),
});

/** The statement as producers hand it over and as the outbox carries it: without `_id` (= eventId) and `stored`. */
export const learningStatementSchema = z.strictObject({
  k: z.string().regex(LEARNER_KEY_PATTERN, 'a learner key'),
  v: z.enum(LEARNING_VERBS),
  o: z.strictObject({ t: z.enum(LEARNING_OBJECT_TYPES), id, p: id.optional() }),
  r: z
    .strictObject({
      completion: z.enum(['submitted', 'expired']).optional(),
      score: z.number().min(0).max(1).optional(),
      durationMs: durationMs.optional(),
      q: z.array(questionResult).max(MAX_QUESTIONS_PER_STATEMENT).optional(),
      rot: gestureCount.optional(),
      zoom: gestureCount.optional(),
      tex: gestureCount.optional(),
      uv: z.tuple([uv, uv]).optional(),
    })
    .optional(),
  c: z.strictObject({
    quizId: id.optional(),
    chapterId: id.optional(),
    modelId: id.optional(),
    modelVersion: z.number().int().min(1).optional(),
    attempt: z.number().int().min(1).optional(),
    src: z.enum(['server', 'client']),
    rel: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/, 'a release version'),
  }),
  ts: z.date(),
});

export type LearningEventData = z.output<typeof learningStatementSchema>;
export type LearningVerb = (typeof LEARNING_VERBS)[number];
export type LearningObjectType = (typeof LEARNING_OBJECT_TYPES)[number];

/** A document of `analytics_statements`: `_id` = statementId = eventId of the outbox (T1) or a server UUID (T2). */
export interface LearningStatement extends LearningEventData {
  _id: string;
  stored: Date;
}
