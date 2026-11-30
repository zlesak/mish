import { QUIZ_LIMITS } from '@mish/quiz-core';

/**
 * Body limit of the quiz writes (ADR 0006 R42, QZ-035): a quiz body may have 1 MiB (QUIZ_LIMITS.quizBodyBytes), more
 * than Nest's default 100 kB. Larger is 413. Granted only to the roles of the writes' matrix role gate (teacher, admin):
 * nobody else makes the app read a megabyte (gated `bodyLimits`, as chapters, DEVCR-M2-5 MAJOR-1).
 */
export const QUIZ_BODY_LIMIT_BYTES = QUIZ_LIMITS.quizBodyBytes;
/** For express.json (`bytes` units: 1mb = 1024 × 1024 bytes). */
export const QUIZ_BODY_LIMIT = `${QUIZ_BODY_LIMIT_BYTES / (1024 * 1024)}mb`;
/** Path the limit applies to (prefix: /api/quizzes and everything below it). */
export const QUIZ_BODY_LIMIT_PATH = '/api/quizzes';
/** The operations whose bodies carry a whole quiz. */
export const QUIZ_WRITE_OPERATIONS = ['createQuiz', 'updateQuiz'] as const;
