import { HttpException } from '@nestjs/common';

/**
 * Error codes from docs/api/common.yaml (`ProblemCode`). The UI picks the user-facing text by `code` and fills it with
 * `params` (#109, #117); a test keeps this list equal to the contract enum.
 */
export const PROBLEM_CODES = [
  'REQUEST_INVALID',
  'UNAUTHENTICATED',
  'ROLE_REQUIRED',
  'NOT_PERMITTED',
  'NOT_FOUND',
  'VERSION_CONFLICT',
  'MODEL_IN_USE',
  'VALIDATION_FAILED',
  'ATTEMPT_CLOSED',
  'ATTEMPT_LIMIT_REACHED',
  'QUIZ_NEEDS_REPAIR',
  'QUIZ_PAST_DUE',
  'ANSWER_INVALID',
  'AREA_NOT_FOUND',
  'GROUP_SYNCED',
  'GROUP_FULL',
  'GRANT_INHERITED',
  'ACCESS_ALL_EXISTS',
  'ALREADY_PUBLISHED',
  'JOIN_CODE_INVALID',
  'TOO_MANY_ATTEMPTS',
  'IDEMPOTENCY_KEY_MISMATCH',
  'REQUEST_ALREADY_DONE',
  'OPERATION_FINISHED',
  'MALWARE_DETECTED',
  'FILE_TOO_LARGE',
  'FILE_TYPE_MISMATCH',
  'MODEL_COMPRESSION_UNSUPPORTED',
  'FILE_SCAN_PENDING',
  'MODEL_PROCESSING',
  'CSV_INVALID',
  'CSV_COLOR_DUPLICATE',
  'MODEL_NOT_PUBLISHED',
  'CONTENT_INVALID',
  'IMAGE_INVALID',
  'IMAGE_TOO_LARGE',
  'IMAGE_QUOTA_EXCEEDED',
  'GROUP_LIMIT_REACHED',
  'COURSE_LIMIT_REACHED',
  'CHAPTER_TOO_LARGE',
  'ARCHIVE_REJECTED',
  'MODEL_CONVERSION_FAILED',
  'OPERATION_TIMED_OUT',
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

/** One field error of a validation failure (`ProblemFieldError` in common.yaml). */
export interface ProblemFieldError {
  readonly pointer?: string;
  readonly parameter?: string;
  readonly code: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

/** An expected failure carried in a `Result` (KD-02). `detail` is for developers and logs, never personal data. */
export interface AppError {
  readonly code: ProblemCode;
  /** 503 instead of the code's status, with Retry-After: an INTERNAL_ERROR the client should retry (a busy key). */
  readonly status?: 503;
  readonly retryAfterSeconds?: number;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly detail?: string;
  readonly errors?: readonly ProblemFieldError[];
  /**
   * VERSION_CONFLICT: who wrote the current version and who may edit the document now (`versionProblem`). Never
   * serialized (`toProblem`).
   */
  readonly savedBy?: { readonly id: string; readonly editors: readonly string[] };
}

/** RFC 9457 problem with `code` and `params` (common.yaml `Problem`). */
export interface Problem {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: ProblemCode;
  readonly params?: Readonly<Record<string, unknown>>;
  readonly detail?: string;
  readonly instance?: string;
  readonly errors?: readonly ProblemFieldError[];
}

interface ProblemKind {
  readonly status: number;
  readonly type: string;
  readonly title: string;
}

/** HTTP status and problem type per code; the types are the values listed in common.yaml `Problem.type`. */
const KINDS: Readonly<Record<ProblemCode, ProblemKind>> = {
  REQUEST_INVALID: { status: 400, type: '/problems/validation', title: 'Bad request' },
  UNAUTHENTICATED: { status: 401, type: '/problems/unauthorized', title: 'Unauthorized' },
  ROLE_REQUIRED: { status: 403, type: '/problems/forbidden', title: 'Forbidden' },
  NOT_PERMITTED: { status: 403, type: '/problems/forbidden', title: 'Forbidden' },
  NOT_FOUND: { status: 404, type: '/problems/not-found', title: 'Not found' },
  VERSION_CONFLICT: { status: 409, type: '/problems/stale-update', title: 'Stale update' },
  MODEL_IN_USE: { status: 409, type: '/problems/model-in-use', title: 'Model in use' },
  VALIDATION_FAILED: { status: 422, type: '/problems/validation', title: 'Validation failed' },
  // M3 (ADR 0006, docs/api/README.md "Chyby"): attempts (R44), answers (R42, R48), quizzes over models (R43).
  ATTEMPT_CLOSED: { status: 409, type: '/problems/attempt-closed', title: 'Attempt closed' },
  ATTEMPT_LIMIT_REACHED: { status: 422, type: '/problems/attempt-limit-reached', title: 'Attempt limit reached' },
  QUIZ_NEEDS_REPAIR: { status: 422, type: '/problems/quiz-needs-repair', title: 'Quiz needs repair' },
  // #1058 (QZ-093): a new attempt after the date of a quiz that closes by it.
  QUIZ_PAST_DUE: { status: 422, type: '/problems/quiz-past-due', title: 'Quiz past its date' },
  ANSWER_INVALID: { status: 422, type: '/problems/answer-invalid', title: 'Answer invalid' },
  AREA_NOT_FOUND: { status: 422, type: '/problems/area-not-found', title: 'Area not found' },
  GROUP_SYNCED: { status: 409, type: '/problems/group-synced', title: 'Group synced' },
  // v1.1 (ADR 0007 R61, R62): a group has at most 2000 members (CRS-015), for adding and for joining by code.
  GROUP_FULL: { status: 422, type: '/problems/group-full', title: 'Group full' },
  GRANT_INHERITED: { status: 409, type: '/problems/grant-inherited', title: 'Grant inherited' },
  // #248 (CRS-023): publishing for selected readers while a direct grant "all signed-in" already exists.
  ACCESS_ALL_EXISTS: { status: 409, type: '/problems/access-all-exists', title: 'Access for all exists' },
  // #248 (CRS-023): readers chosen when publishing an already published chapter (they change in the access panel).
  ALREADY_PUBLISHED: { status: 409, type: '/problems/already-published', title: 'Already published' },
  // v1.1 (ADR 0007 R62): joining a group by code; the limit of failed attempts per user (CRS-018).
  JOIN_CODE_INVALID: { status: 422, type: '/problems/join-code-invalid', title: 'Join code invalid' },
  TOO_MANY_ATTEMPTS: { status: 429, type: '/problems/too-many-attempts', title: 'Too many attempts' },
  IDEMPOTENCY_KEY_MISMATCH: {
    status: 422,
    type: '/problems/idempotency-key-mismatch',
    title: 'Idempotency key mismatch',
  },
  REQUEST_ALREADY_DONE: { status: 409, type: '/problems/request-already-done', title: 'Request already done' },
  OPERATION_FINISHED: { status: 409, type: '/problems/operation-finished', title: 'Operation finished' },
  // M2 (ADR 0005, docs/api/README.md "Chyby"): uploads and their checks (R30, R31), content of a chapter (R33).
  MALWARE_DETECTED: { status: 422, type: '/problems/malware-detected', title: 'Malware detected' },
  FILE_TOO_LARGE: { status: 413, type: '/problems/file-too-large', title: 'File too large' },
  FILE_TYPE_MISMATCH: { status: 422, type: '/problems/file-type-mismatch', title: 'File type mismatch' },
  MODEL_COMPRESSION_UNSUPPORTED: {
    status: 422,
    type: '/problems/model-compression-unsupported',
    title: 'Model compression unsupported',
  },
  FILE_SCAN_PENDING: { status: 409, type: '/problems/file-scan-pending', title: 'File scan pending' },
  MODEL_PROCESSING: { status: 409, type: '/problems/model-processing', title: 'Model processing' },
  CSV_INVALID: { status: 422, type: '/problems/csv-invalid', title: 'CSV invalid' },
  CSV_COLOR_DUPLICATE: { status: 422, type: '/problems/csv-color-duplicate', title: 'CSV colour used twice' },
  MODEL_NOT_PUBLISHED: { status: 422, type: '/problems/model-not-published', title: 'Model not published' },
  CONTENT_INVALID: { status: 422, type: '/problems/content-invalid', title: 'Content invalid' },
  // v1.1 (ADR 0007 R58): chapter images (FILE-023, FILE-024).
  IMAGE_INVALID: { status: 422, type: '/problems/image-invalid', title: 'Image invalid' },
  IMAGE_TOO_LARGE: { status: 422, type: '/problems/image-too-large', title: 'Image too large' },
  // #234 (review follow-ups of v1.1): unused chapter images per uploader (FILE-029), groups per owner (CRS-021), a
  // chapter save over the request limit (CH-033; nginx answers the same body for its own 413).
  IMAGE_QUOTA_EXCEEDED: { status: 422, type: '/problems/image-quota-exceeded', title: 'Image quota exceeded' },
  GROUP_LIMIT_REACHED: { status: 422, type: '/problems/group-limit-reached', title: 'Group limit reached' },
  // Po v1 (ADR 0009 R85, CRS-031): courses per owner, the twin of GROUP_LIMIT_REACHED; implemented by PV-3.
  COURSE_LIMIT_REACHED: { status: 422, type: '/problems/course-limit-reached', title: 'Course limit reached' },
  CHAPTER_TOO_LARGE: { status: 413, type: '/problems/chapter-too-large', title: 'Chapter too large' },
  ARCHIVE_REJECTED: { status: 422, type: '/problems/archive-rejected', title: 'Archive rejected' },
  // Only ever a warning of a succeeded model-processing (M2-12), never an HTTP response; the row keeps the table total.
  MODEL_CONVERSION_FAILED: {
    status: 422,
    type: '/problems/model-conversion-failed',
    title: 'Model conversion failed',
  },
  // Only ever the error of a failed operation (#522), never an HTTP response; the row keeps the table total.
  OPERATION_TIMED_OUT: { status: 500, type: '/problems/operation-timed-out', title: 'Operation timed out' },
  INTERNAL_ERROR: { status: 500, type: 'about:blank', title: 'Internal server error' },
  // A dependency is down (Keycloak's keys): not the user's fault and not a bug, so the UI says "try again shortly".
  SERVICE_UNAVAILABLE: { status: 503, type: 'about:blank', title: 'Service unavailable' },
};

const UNAVAILABLE: ProblemKind = { status: 503, type: 'about:blank', title: 'Service unavailable' };

export function statusOf(code: ProblemCode): number {
  return KINDS[code].status;
}

/** Converts an expected failure into the HTTP problem body; `instance` is the request's correlation id. */
export function toProblem(error: AppError, instance?: string): Problem {
  const kind = error.status === 503 ? UNAVAILABLE : KINDS[error.code];
  return {
    type: kind.type,
    title: kind.title,
    status: kind.status,
    code: error.code,
    ...(error.params === undefined ? {} : { params: error.params }),
    ...(error.detail === undefined ? {} : { detail: error.detail }),
    ...(instance === undefined ? {} : { instance }),
    ...(error.errors === undefined ? {} : { errors: error.errors }),
  };
}

/**
 * HTTP-level refusals that are about the request's form, not about the domain: the router's 405 (a known path without
 * the method), the 413 of a body over the limit and the 415 of a body the operation does not take. They have no code of
 * their own in common.yaml: `REQUEST_INVALID` with the status and a generic RFC 9457 type and title.
 */
export const STATUS_TITLES = {
  405: 'Method not allowed',
  413: 'Payload too large',
  415: 'Unsupported media type',
} as const;
export type StatusProblemStatus = keyof typeof STATUS_TITLES;

export function isStatusProblem(status: number): status is StatusProblemStatus {
  return Object.hasOwn(STATUS_TITLES, status);
}

export function statusProblem(status: StatusProblemStatus, instance?: string): Problem {
  return {
    ...toProblem({ code: 'REQUEST_INVALID' }, instance),
    type: 'about:blank',
    title: STATUS_TITLES[status],
    status,
  };
}

/**
 * Carries an `AppError` through Nest's exception path (guards cannot return a Result). The problem filter renders it;
 * module code should prefer returning a Result and calling `unwrap` at the controller.
 */
export class ProblemException extends HttpException {
  constructor(readonly appError: AppError) {
    super(appError.detail ?? appError.code, appError.status ?? statusOf(appError.code));
  }
}

/** Controller helper: the value of an ok Result, or the error rendered as a Problem. */
export function unwrap<T>(
  result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: AppError },
): T {
  if (result.ok) return result.value;
  throw new ProblemException(result.error);
}
