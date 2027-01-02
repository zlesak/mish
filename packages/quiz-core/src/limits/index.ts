// R42 limits: one source for the editor and the server (422 VALIDATION_FAILED with `pointer` and `params.max`).
// Lengths count Unicode code points, as JSON Schema `maxLength` does. Body sizes (quiz 1 MiB, answer write 16 KiB)
// are enforced by the HTTP layer; they are here so that layer and the docs cite one constant.
export const QUIZ_LIMITS = {
  nameMax: 200,
  descriptionMax: 2000,
  timeLimitMax: 600,
  maxAttemptsMin: 1,
  maxAttemptsMax: 20,
  questionsMin: 1,
  questionsMax: 100,
  questionTextMax: 2000,
  passPercentMin: 1,
  passPercentMax: 100,
  /** QZ-093: the years (UTC) a quiz date can be in. */
  dueYearMin: 2000,
  dueYearMax: 2999,
  pointsMin: 1,
  pointsMax: 100,
  /** Options, ordering items, and each matching column. */
  itemsMin: 2,
  itemsMax: 20,
  itemTextMax: 500,
  acceptableAnswersMax: 20,
  acceptableAnswerMax: 200,
  /** A student's open answer (R42). */
  answerTextMax: 1000,
  quizBodyBytes: 1024 * 1024,
  answerBodyBytes: 16 * 1024,
} as const;

/** questionId and itemId: opaque, safe as a Mongo field name and in a URL (no `$`, `.`, `/`). Others are re-minted. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Ids that would act on a plain object's prototype when a consumer keys an object by them (`answers[qid]`, M3-5):
 * every property name of Object.prototype plus `prototype` (main 30. 11., refining decision 2). Invalid, re-minted.
 */
export const RESERVED_IDS: ReadonlySet<string> = new Set([
  ...Object.getOwnPropertyNames(Object.prototype),
  'prototype',
]);

/** questionId / itemId check: ID_PATTERN and not reserved. */
export const isValidId = (v: unknown): v is string =>
  typeof v === 'string' && ID_PATTERN.test(v) && !RESERVED_IDS.has(v);

/** A finding list never grows past this (a hostile body must not produce a huge 422). */
export const MAX_FINDINGS = 200;
